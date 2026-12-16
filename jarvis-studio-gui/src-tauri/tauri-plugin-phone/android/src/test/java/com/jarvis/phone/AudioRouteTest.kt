package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class AudioRouteTest {

    private fun dev(type: String, name: String = "") = AudioRoute.Device(type, name)

    @Test
    fun namesAndroidsDeviceTypesForTheCore() {
        // AudioDeviceInfo.TYPE_* values, fixed by the SDK.
        assertEquals("builtin_speaker", AudioRoute.typeName(2))
        assertEquals("wired_headset", AudioRoute.typeName(3))
        assertEquals("bluetooth_sco", AudioRoute.typeName(7))
        assertEquals("bluetooth_a2dp", AudioRoute.typeName(8))
        assertEquals("usb_headset", AudioRoute.typeName(22))
        assertEquals("hearing_aid", AudioRoute.typeName(23))
        assertEquals("ble_headset", AudioRoute.typeName(26))
        assertEquals("ble_speaker", AudioRoute.typeName(27))
        assertEquals("ble_broadcast", AudioRoute.typeName(30))
        assertEquals("unknown", AudioRoute.typeName(0))
        assertEquals("other", AudioRoute.typeName(99))
    }

    @Test
    fun keepsOnlyAShortNameAndNeverThePhonesOwn() {
        // The phone's own speaker reports the phone's model: dropped.
        assertEquals(dev("builtin_speaker"), AudioRoute.device(2, "SM-E156B"))
        assertEquals(dev("builtin_mic"), AudioRoute.device(15, "SM-E156B"))
        assertEquals(dev("bluetooth_a2dp", "Galaxy Buds2 Pro"), AudioRoute.device(8, "  Galaxy\nBuds2\u0000 Pro "))
        assertEquals(dev("bluetooth_a2dp"), AudioRoute.device(8, null))
        val long = AudioRoute.shortName("Very Long Bluetooth Earbuds Name That Goes On And On")
        assertEquals("Very Long Bluetooth Earbuds Name That Go", long)
        assertEquals(AudioRoute.NAME_MAX, long.length)
        // Never half an emoji at the cut.
        val emoji = AudioRoute.shortName("a".repeat(AudioRoute.NAME_MAX - 1) + "🎧 buds")
        assertEquals("a".repeat(AudioRoute.NAME_MAX - 1), emoji)
    }

    @Test
    fun picksTheOutputMediaPlaysOn() {
        val phone = listOf(dev("builtin_earpiece"), dev("builtin_speaker"), dev("telephony"))
        assertEquals(dev("builtin_speaker"), AudioRoute.pickOutput(phone))
        assertEquals(dev("builtin_speaker"), AudioRoute.pickOutput(emptyList()))
        // Earbuds on both profiles: media goes over A2DP.
        val buds = phone + dev("bluetooth_sco", "Buds") + dev("bluetooth_a2dp", "Buds")
        assertEquals(dev("bluetooth_a2dp", "Buds"), AudioRoute.pickOutput(buds))
        // A headset only on the call profile doesn't carry media.
        assertEquals(dev("builtin_speaker"), AudioRoute.pickOutput(phone + dev("bluetooth_sco", "Mono")))
        assertEquals(dev("wired_headset"), AudioRoute.pickOutput(phone + dev("wired_headset")))
        assertEquals(dev("ble_headset", "Le"), AudioRoute.pickOutput(phone + dev("wired_headset") + dev("ble_headset", "Le")))
    }

    @Test
    fun picksTheMicAWebViewRecordingOpens() {
        val mics = listOf(dev("builtin_mic"), dev("bluetooth_sco", "Buds"))
        assertEquals(dev("builtin_mic"), AudioRoute.pickInput(mics))
        assertEquals(dev("wired_headset"), AudioRoute.pickInput(mics + dev("wired_headset")))
        assertEquals(dev("builtin_mic"), AudioRoute.pickInput(emptyList()))
    }

    @Test
    fun theSeqMovesOnlyWhenTheRouteChanges() {
        val tracker = AudioRoute.Tracker()
        val speaker = AudioRoute.Snapshot(dev("builtin_speaker"), dev("builtin_mic"), false)
        val buds = speaker.copy(output = dev("bluetooth_a2dp", "Buds"))
        val first = tracker.offer(speaker)
        assertEquals(first, tracker.offer(speaker))
        val second = tracker.offer(buds)
        assertNotEquals(first, second)
        assertEquals(second, tracker.offer(buds.copy()))
        assertEquals(second + 1, tracker.offer(buds.copy(carMode = true)))
        assertEquals(second + 2, tracker.offer(speaker))
    }
}
