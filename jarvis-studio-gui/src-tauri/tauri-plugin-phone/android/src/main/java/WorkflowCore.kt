package com.jarvis.phone

import java.security.MessageDigest
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject

/**
 * Replays a learned workflow (procedural learning v2: `memory/proceduralTypes.ts`) with
 * no model in the loop. Every step finds its control by a stable selector (resource id
 * or content description, never a coordinate or an index), acts through the operator's
 * receipt-checked [OperatorDevice], then waits for the step's own postconditions on a
 * FRESH observation. Nothing counts as done because an action returned true.
 *
 * The run ends at the first thing that doesn't hold:
 *   • a selector that matches nothing or several controls → `drift` (the app's UI moved;
 *     JS disables the workflow until it is re-recorded),
 *   • an action the device refused → `execution_failed`,
 *   • a postcondition still false after [postTimeoutMs] → `postcondition_failed`.
 * Only a run where every postcondition held produces a receipt, and the receipt says
 * which conditions were checked (`checkedPostconditions`) so JS can't count a partial run.
 *
 * Android-free like OperatorCore, so it is unit-tested on the JVM (WorkflowCoreTest).
 * WorkflowRunner.kt is the Android glue.
 */

data class WfSelector(
    val packageName: String,
    val resourceId: String = "",
    val contentDescription: String = "",
    val testTag: String = "",
    /** `textEquals`: "the row whose text equals {parameter}" (MASTERPLAN F6). The control's
     *  words must equal this run's value of the parameter; the workflow stores only the
     *  parameter's name. Only on a tap, long-press or wait step, beside a resource id. */
    val textParameter: String = "",
    /** The run's value for [textParameter], bound by [WorkflowRun] (never stored). */
    val textValue: String = "",
) {
    /** Every field the selector names must match; unnamed fields are ignored. A test tag
     *  reaches the tree as a resource id (Compose's testTagsAsResourceId). A text selector
     *  with no value bound matches nothing. */
    fun matches(node: OpNode): Boolean =
        (resourceId.isEmpty() || node.id == resourceId) &&
            (contentDescription.isEmpty() || node.description == contentDescription) &&
            (testTag.isEmpty() || node.id == testTag || node.id.endsWith(":id/$testTag")) &&
            (textParameter.isEmpty() || textMatches(node, wordsKey(textValue)))

    fun label(): String = contentDescription.ifEmpty { resourceId.substringAfter(":id/").ifEmpty { testTag } }
}

sealed class WfCondition {
    data class AppForeground(val packageName: String) : WfCondition()
    data class Present(val selector: WfSelector) : WfCondition()
    data class Absent(val selector: WfSelector) : WfCondition()
    data class State(val selector: WfSelector, val state: String, val equals: Boolean) : WfCondition()
    data class Value(val selector: WfSelector, val parameter: String) : WfCondition()
    object StructureChanged : WfCondition()
}

data class WfStep(
    val stepId: String,
    val action: String,
    val packageName: String = "",
    val selector: WfSelector? = null,
    val parameter: String = "",
    val direction: String = "",
    val postconditions: List<WfCondition>,
)

data class WfParameter(val name: String, val required: Boolean)

data class Workflow(
    val workflowId: String,
    val revision: Int,
    val packageName: String,
    val parameters: List<WfParameter>,
    val preconditions: List<WfCondition>,
    val steps: List<WfStep>,
    /** A demonstration's last tap (Send, say) that the playbook leaves to the user: only
     *  its label, for the result. The run stops before it; nothing here can press it. */
    val handoffLabel: String = "",
) {
    val postconditionCount: Int get() = steps.sumOf { it.postconditions.size }

    companion object {
        /** Parses the JS store's typed workflow. Throws [IllegalArgumentException] on anything
         *  this executor can't run, so a malformed workflow never half-runs. */
        fun parse(json: JSONObject): Workflow {
            val app = json.optJSONObject("app") ?: throw IllegalArgumentException("no app constraint")
            val pkg = app.optString("packageName").ifEmpty { throw IllegalArgumentException("no package") }
            fun selector(o: JSONObject?, textOk: Boolean = false): WfSelector {
                o ?: throw IllegalArgumentException("missing selector")
                val text = if (o.has("textEquals")) {
                    require(textOk) { "a text selector here" }
                    o.optJSONObject("textEquals")?.optString("parameter").orEmpty().ifEmpty {
                        throw IllegalArgumentException("textEquals without a parameter")
                    }
                } else ""
                val s = WfSelector(
                    o.optString("packageName"),
                    o.optString("resourceId"),
                    o.optString("contentDescription"),
                    o.optString("testTag"),
                    textParameter = text,
                )
                // Words alone could be anywhere on screen: the row must be a view the app named.
                require(text.isEmpty() || s.resourceId.isNotEmpty()) { "a text selector without a resource id" }
                require(s.packageName == pkg) { "selector for another app" }
                require(s.resourceId.isNotEmpty() || s.contentDescription.isNotEmpty() || s.testTag.isNotEmpty()) {
                    "selector without an anchor"
                }
                return s
            }
            fun condition(o: JSONObject): WfCondition = when (o.optString("kind")) {
                "app_foreground" -> WfCondition.AppForeground(o.optString("packageName"))
                "element_present" -> WfCondition.Present(selector(o.optJSONObject("selector")))
                "element_absent" -> WfCondition.Absent(selector(o.optJSONObject("selector")))
                "element_state" -> WfCondition.State(
                    selector(o.optJSONObject("selector")),
                    o.optString("state").also {
                        require(it in setOf("enabled", "selected", "checked", "focused", "scrollable")) { "bad state" }
                    },
                    o.optBoolean("equals"),
                )
                "element_value" -> WfCondition.Value(
                    selector(o.optJSONObject("selector")),
                    o.optJSONObject("value")?.optString("parameter").orEmpty().ifEmpty {
                        throw IllegalArgumentException("value without a parameter")
                    },
                )
                "structure_changed" -> WfCondition.StructureChanged
                else -> throw IllegalArgumentException("unknown condition ${o.optString("kind")}")
            }
            fun conditions(a: JSONArray?): List<WfCondition> =
                (0 until (a?.length() ?: 0)).map { condition(a!!.getJSONObject(it)) }
            val procedure = json.optJSONArray("procedure") ?: throw IllegalArgumentException("no procedure")
            val steps = (0 until procedure.length()).map { i ->
                val o = procedure.getJSONObject(i)
                val action = o.optString("action")
                require(action in SUPPORTED_ACTIONS) { "unsupported action $action" }
                if (action == "press_enter") {
                    // Enter in a chat box sends: only a search field's (procedural.rs agrees).
                    val sel = o.optJSONObject("selector")
                    val named = listOf("resourceId", "contentDescription", "testTag").joinToString(" ") { sel?.optString(it).orEmpty() }
                    require(SEARCH_FIELD.containsMatchIn(named)) { "Enter outside a search field" }
                }
                WfStep(
                    stepId = o.optString("stepId"),
                    action = action,
                    packageName = o.optString("packageName"),
                    selector = if (action in SELECTOR_ACTIONS) {
                        selector(o.optJSONObject("selector"), textOk = action in TEXT_SELECTOR_ACTIONS)
                    } else null,
                    parameter = o.optJSONObject("value")?.optString("parameter").orEmpty(),
                    direction = o.optString("direction"),
                    postconditions = conditions(o.optJSONArray("postconditions")).also {
                        require(it.isNotEmpty()) { "step without a postcondition" }
                    },
                )
            }
            require(steps.isNotEmpty()) { "empty procedure" }
            val params = json.optJSONArray("parameters")
            return Workflow(
                workflowId = json.optString("workflowId"),
                revision = json.optInt("revision"),
                packageName = pkg,
                parameters = (0 until (params?.length() ?: 0)).map {
                    val p = params!!.getJSONObject(it)
                    WfParameter(p.optString("name"), p.optBoolean("required"))
                },
                preconditions = conditions(json.optJSONArray("preconditions")),
                steps = steps,
                handoffLabel = json.optJSONObject("handoff")?.optString("label").orEmpty().trim().take(40),
            )
        }

        val SELECTOR_ACTIONS = setOf("tap", "long_press", "set_text", "clear_text", "scroll", "wait_for", "press_enter")
        val TEXT_SELECTOR_ACTIONS = setOf("tap", "long_press", "wait_for")
        val SEARCH_FIELD = Regex("search|query|find|url|omnibox", RegexOption.IGNORE_CASE)
        // read_element is in the schema but returns data, which a replay has nowhere to put.
        val SUPPORTED_ACTIONS = SELECTOR_ACTIONS + setOf("open_app", "back", "home")
    }
}

data class WfOutcome(
    val ok: Boolean,
    /** `succeeded`, `cancelled`, `execution_failed`, `postcondition_failed` or `drift`. */
    val kind: String,
    val summary: String,
    /** For `drift`: `selector_missing`, `selector_ambiguous` or `ui_drift`. */
    val driftReason: String = "",
    /** Set only when every postcondition held. */
    val receipt: JSONObject? = null,
)

class WorkflowRun(
    private val device: OperatorDevice,
    private val workflow: Workflow,
    private val params: Map<String, String>,
    private val runId: String,
    private val versionCode: Long,
    private val versionName: String,
    private val shouldStop: () -> Boolean = { false },
    /** Each step-feed line, its outcome, and the step's action as its kind (see OperatorOptions). */
    private val onStep: (String, Boolean, String) -> Unit = { _, _, _ -> },
    private val resolveTimeoutMs: Long = 3_000L,
    private val postTimeoutMs: Long = 8_000L,
    private val pollMs: Long = 200L,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val proof = StringBuilder()
    private var checked = 0

    suspend fun run(): WfOutcome = try {
        execute()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        WfOutcome(false, "execution_failed", "The replay stopped unexpectedly: ${e.message}")
    }

    private suspend fun execute(): WfOutcome {
        val missing = workflow.parameters.filter { it.required && params[it.name].isNullOrEmpty() }.map { it.name }
        if (missing.isNotEmpty()) {
            return WfOutcome(false, "execution_failed", "Missing values for: ${missing.joinToString()}.")
        }
        for ((i, step) in workflow.steps.withIndex()) {
            if (shouldStop()) return WfOutcome(false, "cancelled", "Stopped.")
            val before = device.observe()
            val acted = act(step, before) ?: return failed(step, "execution_failed", "No result")
            if (!acted.first.ok) return acted.second!!
            val label = describe(step)
            val waited = await(step.postconditions, before)
            if (waited != null) {
                onStep("$label — didn't happen: $waited", false, step.action)
                return WfOutcome(false, "postcondition_failed", "Step ${i + 1} ($label) didn't have the expected result: $waited.")
            }
            proof.append(step.stepId).append('|')
            onStep(label, true, step.action)
            // The start screen is only known once the app is open.
            if (i == 0 && step.action == "open_app" && workflow.preconditions.isNotEmpty()) {
                val pre = await(workflow.preconditions, null, countChecked = false)
                if (pre != null) {
                    return WfOutcome(false, "postcondition_failed", "${workflow.packageName} didn't open on the screen the task starts from: $pre.")
                }
            }
        }
        val receipt = JSONObject()
            .put("runId", runId)
            .put("workflowRevision", workflow.revision)
            .put("proofDigest", sha256("$runId|${workflow.workflowId}|${workflow.revision}|$proof"))
            .put("independentlyVerified", true)
            .put("deterministic", true)
            .put("verifier", "native_accessibility")
            .put("executorId", "native_workflow_executor")
            .put("verifierId", "native_postcondition_checker")
            .put("packageName", workflow.packageName)
            .put("versionCode", versionCode)
            .put("versionName", versionName)
            .put("checkedPostconditions", checked)
            .put("verifiedAt", now())
        val left = if (workflow.handoffLabel.isEmpty()) "" else " “${workflow.handoffLabel}” is left for you to press; nothing was sent."
        return WfOutcome(true, "succeeded", "All ${workflow.steps.size} steps ran and every result was checked.$left", receipt = receipt)
    }

    private fun failed(step: WfStep, kind: String, why: String, drift: String = ""): WfOutcome {
        onStep("${describe(step)} — $why", false, step.action)
        return WfOutcome(false, kind, "${describe(step)}: $why", drift)
    }

    /** Runs one step's action. Returns the device result, plus the outcome to end with if it failed. */
    private suspend fun act(step: WfStep, before: OpObservation): Pair<OpResult, WfOutcome?>? {
        if (step.action == "open_app") {
            val r = device.openApp(step.packageName)
            return r to if (r.ok) null else failed(step, "execution_failed", r.summary)
        }
        if (step.action == "back") return device.back().let { it to if (it.ok) null else failed(step, "execution_failed", it.summary) }
        if (step.action == "home") return device.home().let { it to if (it.ok) null else failed(step, "execution_failed", it.summary) }
        val selector = step.selector?.let(::bound) ?: return null
        val (node, obs, drift) = resolve(selector, before)
        if (node == null) {
            val (reason, why) = when (drift) {
                "selector_ambiguous" -> drift to "several controls match it now"
                "ui_drift" -> drift to "${workflow.packageName} isn't on screen"
                else -> "selector_missing" to "it isn't on screen any more"
            }
            return OpResult(false, why, reason) to failed(step, "drift", why, reason)
        }
        if (step.action == "wait_for") return OpResult(true, "found") to null
        // A row picked by its words is only as safe as the words the run supplied: the
        // operator's own policy judges it as it would a tap the model asked for.
        if (selector.textParameter.isNotEmpty()) {
            val cmd = JSONObject().put("do", step.action).put("target", node.index)
            val risk = classifyAction("", cmd, obs, "R1").risk
            if (risk !in setOf("R0", "R1")) {
                val why = "the row it names could send, pay or change something, so a playbook won't touch it"
                return OpResult(false, why, "policy_blocked") to failed(step, "execution_failed", why)
            }
        }
        val target = OpTarget(node.index, obs.generation, node.windowId, obs.app, node.selector)
        val r = when (step.action) {
            "tap" -> device.tap(target)
            "long_press" -> device.longPress(target)
            "set_text" -> device.setText(target, params[step.parameter].orEmpty())
            "clear_text" -> device.setText(target, "")
            "press_enter" -> device.pressEnter(target)
            "scroll" -> device.scroll(step.direction)
            else -> OpResult(false, "Unsupported action ${step.action}.")
        }
        return r to if (r.ok) null else failed(step, "execution_failed", r.summary)
    }

    /** [s] with this run's value for its text parameter, if it has one. */
    private fun bound(s: WfSelector): WfSelector =
        if (s.textParameter.isEmpty()) s else s.copy(textValue = params[s.textParameter].orEmpty())

    /** The one control [selector] names, waiting [resolveTimeoutMs] for a loading screen.
     *  Returns (node, its observation, drift reason when none). */
    private suspend fun resolve(selector: WfSelector, first: OpObservation): Triple<OpNode?, OpObservation, String> {
        val deadline = now() + resolveTimeoutMs
        var obs = first
        while (true) {
            val matches = if (obs.app == selector.packageName) obs.nodes.filter(selector::matches) else emptyList()
            if (matches.size == 1) return Triple(matches.single(), obs, "")
            if (now() >= deadline) {
                val reason = when {
                    matches.size > 1 -> "selector_ambiguous"
                    obs.app != selector.packageName -> "ui_drift"
                    else -> "selector_missing"
                }
                return Triple(null, obs, reason)
            }
            delay(pollMs)
            obs = device.observe()
        }
    }

    /** Polls until every condition holds; returns null, or a description of the first one
     *  still false at the deadline. [before] is the observation the step started from. */
    private suspend fun await(conditions: List<WfCondition>, before: OpObservation?, countChecked: Boolean = true): String? {
        val deadline = now() + postTimeoutMs
        val startDigest = before?.let(::structureDigest)
        while (true) {
            val obs = device.observe()
            val failing = conditions.firstOrNull { !holds(it, obs, startDigest) }
            if (failing == null) {
                if (countChecked) checked += conditions.size
                proof.append(structureDigest(obs)).append(':').append(obs.generation).append('|')
                return null
            }
            if (now() >= deadline) return explain(failing)
            delay(pollMs)
        }
    }

    private fun unique(selector: WfSelector, obs: OpObservation): OpNode? =
        if (obs.app != selector.packageName) null else obs.nodes.filter(selector::matches).singleOrNull()

    internal fun holds(c: WfCondition, obs: OpObservation, startDigest: String?): Boolean = when (c) {
        is WfCondition.AppForeground -> obs.app == c.packageName
        is WfCondition.Present -> obs.app == c.selector.packageName && obs.nodes.any(c.selector::matches)
        is WfCondition.Absent -> obs.app == c.selector.packageName && obs.nodes.none(c.selector::matches)
        is WfCondition.State -> unique(c.selector, obs)?.let { n ->
            when (c.state) {
                "enabled" -> n.enabled
                "selected" -> n.selected
                "checked" -> n.checked == true
                "focused" -> n.focused
                "scrollable" -> n.scrollable
                else -> null
            } == c.equals
        } ?: false
        // The tree holds at most 160 characters of a field's text.
        is WfCondition.Value -> unique(c.selector, obs)?.text == params[c.parameter].orEmpty().trim().take(160)
        WfCondition.StructureChanged -> startDigest != null && structureDigest(obs) != startDigest
    }

    private fun explain(c: WfCondition): String = when (c) {
        is WfCondition.AppForeground -> "${c.packageName} isn't in front"
        is WfCondition.Present -> "“${c.selector.label()}” never appeared"
        is WfCondition.Absent -> "“${c.selector.label()}” is still there"
        is WfCondition.State -> "“${c.selector.label()}” isn't ${if (c.equals) "" else "un"}${c.state}"
        is WfCondition.Value -> "“${c.selector.label()}” doesn't hold the typed text"
        WfCondition.StructureChanged -> "the screen didn't change"
    }

    private fun describe(step: WfStep): String = when (step.action) {
        "open_app" -> "Open ${step.packageName}"
        "tap", "long_press" -> step.selector?.takeIf { it.textParameter.isNotEmpty() }
            ?.let { "${if (step.action == "tap") "Tap" else "Long-press"} the “${it.label()}” row that says your ${it.textParameter.replace('_', ' ')}" }
            ?: "${if (step.action == "tap") "Tap" else "Long-press"} “${step.selector?.label()}”"
        "set_text" -> "Type ${step.parameter} into “${step.selector?.label()}”"
        "clear_text" -> "Clear “${step.selector?.label()}”"
        "scroll" -> "Scroll ${step.direction}"
        "wait_for" -> "Wait for “${step.selector?.label()}”"
        "press_enter" -> "Press Enter in “${step.selector?.label()}”"
        else -> step.action
    }

    companion object {
        /** What the screen IS, not what it says: controls and their state, never their text
         *  (a clock on screen would make every screen "change"). */
        fun structureDigest(obs: OpObservation): String = sha256(
            obs.app + "\n" + obs.nodes.joinToString("\n") { n ->
                "${n.id}|${n.description}|${n.role}|${n.checked}|${n.selected}|${n.enabled}|${n.focused}"
            },
        )

        fun sha256(text: String): String =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
    }
}
