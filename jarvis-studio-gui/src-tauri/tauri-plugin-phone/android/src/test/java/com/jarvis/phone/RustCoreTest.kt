package com.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The real Rust core over JNI, from the JVM: Gradle builds it for this computer first
 * (`src-tauri/core-jni-host`, build.gradle.kts).
 */
class RustCoreTest {
    @Test fun theCoreLoadsAndAnswers() {
        assertTrue("the Rust core library didn't load", RustCore.available())
        assertEquals("dumb", RustCore.ask("policy.task_model_class", "hi"))
        assertTrue(RustCore.lastMicros >= 0)
    }

    @Test fun badInputIsAnErrorValueNeverACrash() {
        assertTrue(RustCore.bridge("not json")!!.startsWith("{\"err\""))
        assertTrue(RustCore.bridge("""{"op":"nope.nothing","args":[]}""")!!.startsWith("{\"err\""))
        assertNull(RustCore.ask("nope.nothing"))
        assertNull(RustCore.ask("schedule.check_plan")) // no argument
    }

    @Test fun onlyAnOkValueIsAnAnswer() {
        assertEquals(true, RustCore.answer("""{"ok":true}"""))
        assertEquals(JSONObject.NULL, RustCore.answer("""{"ok":null}"""))
        for (reply in listOf(null, "", "garbage", "[]", """{"err":"unknown operation"}""")) assertNull(RustCore.answer(reply))
    }
}
