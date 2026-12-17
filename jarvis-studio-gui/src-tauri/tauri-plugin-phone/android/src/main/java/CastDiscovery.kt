package com.jarvis.phone

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Finds Cast devices on the home Wi-Fi: mDNS `_googlecast._tcp` through Android's
 * NsdManager (the system's own resolver, so no multicast lock or extra permission), for a
 * few seconds, then resolves each one, one at a time (older Android allows one resolve
 * at a time). What a device says about itself (CastProtocol.device) is untrusted text.
 * Blocking: call it off the main thread.
 */
internal class CastDiscovery(context: Context) {
    data class Scan(val devices: List<CastDevice>, val error: String)

    private val nsd = context.applicationContext.getSystemService(Context.NSD_SERVICE) as NsdManager?

    fun scan(timeoutMs: Long): Scan {
        val manager = nsd ?: return Scan(emptyList(), "This phone can't look for devices on the network.")
        val found = ConcurrentLinkedQueue<NsdServiceInfo>()
        var failed = 0
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {}
            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                if (found.size < MAX_FOUND) found.add(serviceInfo)
            }
            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                failed = errorCode
            }
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        try {
            manager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (e: Exception) {
            return Scan(emptyList(), "Looking for Cast devices failed (${e.javaClass.simpleName}).")
        }
        try {
            Thread.sleep(timeoutMs.coerceIn(1_000L, 15_000L))
        } catch (_: InterruptedException) {
        }
        try {
            manager.stopServiceDiscovery(listener)
        } catch (_: Exception) {
        }
        if (failed != 0 && found.isEmpty()) {
            return Scan(emptyList(), "Looking for Cast devices failed (error $failed). Is Wi-Fi on?")
        }
        val out = mutableListOf<CastDevice>()
        val seen = mutableSetOf<String>()
        val resolveUntil = System.currentTimeMillis() + RESOLVE_BUDGET_MS
        for (info in found) {
            if (System.currentTimeMillis() > resolveUntil) break
            if (!seen.add(info.serviceName ?: "")) continue
            val resolved = resolve(manager, info) ?: continue
            @Suppress("DEPRECATION")
            val host = resolved.host?.hostAddress ?: continue
            val attrs: Map<String, ByteArray?> = try {
                resolved.attributes ?: emptyMap()
            } catch (_: Exception) {
                emptyMap()
            }
            val device = CastProtocol.device(attrs, resolved.serviceName ?: "", host, resolved.port) ?: continue
            if (out.none { it.id == device.id }) out.add(device)
        }
        return Scan(out, "")
    }

    // resolveService is deprecated in API 34 for registerServiceInfoCallback; it still works
    // there, and it is the one call that works on every version this app runs on (24+).
    @Suppress("DEPRECATION")
    private fun resolve(manager: NsdManager, info: NsdServiceInfo): NsdServiceInfo? {
        val latch = CountDownLatch(1)
        var result: NsdServiceInfo? = null
        val listener = object : NsdManager.ResolveListener {
            override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                latch.countDown()
            }
            override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                result = serviceInfo
                latch.countDown()
            }
        }
        try {
            manager.resolveService(info, listener)
        } catch (_: Exception) {
            return null
        }
        latch.await(RESOLVE_MS, TimeUnit.MILLISECONDS)
        return result
    }

    companion object {
        const val SERVICE_TYPE = "_googlecast._tcp"
        const val RESOLVE_MS = 3_000L
        const val RESOLVE_BUDGET_MS = 10_000L
        const val MAX_FOUND = 16
    }
}
