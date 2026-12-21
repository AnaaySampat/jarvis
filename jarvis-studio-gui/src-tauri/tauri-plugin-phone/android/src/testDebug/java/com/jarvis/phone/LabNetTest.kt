package com.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Test

class LabNetTest {
    private val url = "https://generativelanguage.googleapis.com/v1beta/models/m:generateContent?alt=json"

    @Test fun aLabBuildSendsHttpsToTheLaptop() = assertEquals(
        "http://127.0.0.1:8787/generativelanguage.googleapis.com/v1beta/models/m:generateContent?alt=json",
        LabNet.rewrite(url, lab = true),
    )

    @Test fun aLabBuildLeavesHttpAlone() =
        assertEquals("http://192.168.0.9:8931/mcp", LabNet.rewrite("http://192.168.0.9:8931/mcp", lab = true))

    @Test fun anyOtherDebugBuildChangesNothing() = assertEquals(url, LabNet.rewrite(url, lab = false))
}
