package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The JNI spike from the JVM. Gradle's unit tests have no app library, so there the core
 * is unavailable and every call answers null (Kotlin decides alone). Run with
 * `-Djava.library.path=<dir of a host build of core_jni.rs>` and
 * `-Djarvis.core.required=true` to call the real Rust core (docs/TESTS-NEEDED.md, F2).
 */
class RustCoreTest {
    private val required = System.getProperty("jarvis.core.required") == "true"
    private val plan =
        """{"version":2,"strategy":"plan-runner","source":"routine","steps":[""" +
            """{"kind":"device","action":"dnd_on","says":"turn Do Not Disturb on"},""" +
            """{"kind":"call","to":"Mum","app":"phone","says":"call Mum"}]}"""

    @Test fun withoutTheLibraryEveryCallIsNull() {
        if (RustCore.available()) return
        assertFalse(required)
        assertNull(RustCore.bridge("""{"op":"core.version","args":[]}"""))
    }

    @Test fun theRustReaderAgreesWithKotlinOnEveryPlan() {
        if (!RustCore.available()) {
            assertFalse("the Rust core library didn't load", required)
            return
        }
        val plans = listOf(
            plan,
            plan.replace("dnd_on", "lock_screen"),
            plan.replace("\"version\":2", "\"version\":1"),
            plan.replace("\"app\":\"phone\"", "\"app\":\"telegram\""),
            plan.replace("{\"kind\":\"device\"", "{\"kind\":\"app\""),
            """{"version":2,"strategy":"plan-runner","source":"routine","steps":[]}""",
        )
        for (p in plans) {
            val kotlin = PlanCore.check(p)
            val rust = PlanCore.rustVerdict(RustCore.bridge(PlanCore.checkRequest(p)!!))
            assertEquals(p, kotlin, rust)
        }
        assertTrue(PlanCore.agreed(PlanCore.check(plan), PlanCore.rustVerdict(RustCore.bridge(PlanCore.checkRequest(plan)!!))))
        // Bad input is an error value, never a crash of the process.
        assertTrue(RustCore.bridge("not json")!!.startsWith("{\"err\""))
        assertTrue(RustCore.bridge("""{"op":"nope.nothing","args":[]}""")!!.startsWith("{\"err\""))
        // The spike's number: a warm call's cost.
        repeat(50) { RustCore.bridge(PlanCore.checkRequest(plan)!!) }
        println("RustCore warm check_plan call: ${RustCore.lastMicros} µs")
        assertTrue(RustCore.lastMicros >= 0)
    }
}
