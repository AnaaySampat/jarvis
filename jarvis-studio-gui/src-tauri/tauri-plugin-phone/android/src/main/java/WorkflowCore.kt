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
 *   • a row picked by this run's words, and nothing on screen says them → `not_found`: the
 *     person or thing isn't there, which says nothing about the app,
 *   • an action the device refused → `execution_failed`,
 *   • a postcondition still false after [postTimeoutMs] → `postcondition_failed`.
 * Only a run where every postcondition held produces a receipt, and the receipt says
 * which conditions were checked (`checkedPostconditions`) so JS can't count a partial run.
 *
 * App Atlas (MASTERPLAN §2) adds two things around that:
 *   • A brink: a learned send task's last tap (Send), kept as its own selector. The run
 *     goes to it at full speed, then asks the user once on an F4 decision ([approve],
 *     Decisions.approveForTask) with the real screen showing, finds the control again on
 *     the CURRENT screen and presses it only on "allow". Declined or unanswered: nothing is
 *     pressed and the screen stays as it is. Pay, delete or sign-in can never be a brink.
 *   • Repair. A control that isn't found any more is looked for by its id alone, then its
 *     description alone (an app renamed or re-ided it); if that fails and [repair] is set,
 *     the native operator does just that step from the screen showing now, and the control
 *     it used becomes the step's new selector. Never for a row picked by its words (a
 *     wrong guess could pick another person), never for a control that sends or pays, at
 *     most [MAX_OPERATOR_REPAIRS] per run. A repaired run ends `repaired` with the repairs
 *     listed and no receipt: the repaired path is a new revision that earns its place again.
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

/** A learned send task's last tap, which the run asks about before pressing (App Atlas). */
data class WfBrink(val label: String, val selector: WfSelector, val postconditions: List<WfCondition>)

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
    /** The last tap the run asks the user about before pressing, or null. */
    val brink: WfBrink? = null,
) {
    val postconditionCount: Int get() = steps.sumOf { it.postconditions.size }

    companion object {
        /** Parses the JS store's typed workflow. Throws [IllegalArgumentException] on anything
         *  this executor can't run, so a malformed workflow never half-runs. */
        fun parse(json: JSONObject): Workflow {
            require(RustCore.available()) { "JARVIS's decision core didn't load" }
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
                    // Enter in a chat box sends: only a search field's.
                    val sel = o.optJSONObject("selector")
                    val named = listOf("resourceId", "contentDescription", "testTag").joinToString(" ") { sel?.optString(it).orEmpty() }
                    require(ControlWords.of(named).searchField) { "Enter outside a search field" }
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
            val brink = json.optJSONObject("brink")?.let { b ->
                require(json.optJSONObject("handoff") == null) { "a step left to you and a step asked about" }
                val label = b.optString("label").trim()
                require(label.isNotEmpty() && label.length <= 40) { "a brink without a label" }
                val sel = selector(b.optJSONObject("selector"))
                require(ControlWords.of("${sel.resourceId} ${sel.contentDescription} ${sel.testTag}").brinkable && !ControlWords.moneyApp(pkg)) {
                    "a brink that doesn't send (it may never pay, delete or sign in, or sit in a payment app)"
                }
                WfBrink(label, sel, conditions(b.optJSONArray("postconditions")).also {
                    require(it.isNotEmpty()) { "a brink without a postcondition" }
                })
            }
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
                brink = brink,
            )
        }

        val SELECTOR_ACTIONS = setOf("tap", "long_press", "set_text", "clear_text", "scroll", "wait_for", "press_enter")
        val TEXT_SELECTOR_ACTIONS = setOf("tap", "long_press", "wait_for")
        // read_element is in the schema but returns data, which a replay has nowhere to put.
        val SUPPORTED_ACTIONS = SELECTOR_ACTIONS + setOf("open_app", "back", "home")
    }
}

/**
 * What a control's own words allow a replay to do with it, and which apps may never get a
 * Send: the Rust core's rules (`core/src/memory/atlas.rs`), asked over JNI. The word lists
 * and the payment apps live there only. With no answer, everything is refused.
 */
internal data class ControlWords(
    /** Send, share, post or reply, and nothing about money, deleting or accounts. */
    val brinkable: Boolean,
    /** It sends, pays, deletes or signs in: a repair may never land on it. */
    val consequential: Boolean,
    /** A search or address box, the only field Enter is pressed in. */
    val searchField: Boolean,
) {
    companion object {
        /** [named]: the control's ids, description and text, space-joined. */
        fun of(named: String): ControlWords = read(RustCore.ask("memory.control_words", named))

        internal fun read(answer: Any?): ControlWords {
            val o = answer as? JSONObject
            return ControlWords(
                brinkable = o?.opt("brinkable") == true,
                consequential = o?.opt("consequential") != false,
                searchField = o?.opt("searchField") == true,
            )
        }

        /** An app where a send can move money. */
        fun moneyApp(packageName: String): Boolean = RustCore.ask("memory.atlas_money_app", packageName) != false
    }
}

data class WfOutcome(
    val ok: Boolean,
    /** `succeeded`, `repaired`, `cancelled`, `execution_failed`, `postcondition_failed`,
     *  `drift`, `not_found`, or `brink_unverified` / `brink_failed` (Send pressed but not seen to work, or
     *  the press failed: ok is false and there is no receipt). */
    val kind: String,
    val summary: String,
    /** For `drift`: `selector_missing`, `selector_ambiguous` or `ui_drift`. */
    val driftReason: String = "",
    /** Set only when every postcondition held and nothing was repaired. */
    val receipt: JSONObject? = null,
    /** The brink, if the workflow has one: `pressed`, `unverified` (pressed, result not
     *  seen), `declined`, `no_answer`, `gone` (not on screen any more), `refused` (the
     *  policy judged it R3), `changed` (another chat or the typed words gone after the OK),
     *  `failed` (the press didn't go through), `not_asked`. */
    val brink: String = "",
    /** What was repaired, for a `repaired` run: [{stepId, how, from, to}], selectors only. */
    val repairs: JSONArray = JSONArray(),
    /** How long the steps took, without the wait for the user's answer at a brink. */
    val stepsMs: Long = 0L,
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
    /** The user's OK for the brink, on an F4 decision; null = nobody can be asked. */
    private val approve: (suspend (reason: String) -> OperatorAnswer)? = null,
    /** The native operator doing just one step from the current screen; returns the
     *  control it used, or null. null = no repair by the operator. */
    private val repair: (suspend (step: WfStep, intent: String) -> WfSelector?)? = null,
    private val appLabel: String = workflow.packageName,
) {
    private val proof = StringBuilder()
    private var checked = 0
    /** Selectors repaired this run (stored selector → the one that found the control). */
    private val fixed = mutableMapOf<WfSelector, WfSelector>()
    private val repairs = JSONArray()
    private var operatorRepairs = 0
    private val startedAt = now()

    suspend fun run(): WfOutcome = try {
        execute()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Stopped) {
        WfOutcome(false, "cancelled", "Stopped.")
    } catch (e: Exception) {
        WfOutcome(false, "execution_failed", "The replay stopped unexpectedly: ${e.message}")
    }

    /** STOP in the middle of a step. A wait it cuts short says nothing about the app, so it
     *  may never end as drift or a failed step: those switch the playbook off. */
    private class Stopped : Exception()

    private fun checkStop() {
        if (shouldStop()) throw Stopped()
    }

    private suspend fun execute(): WfOutcome {
        val missing = workflow.parameters.filter { it.required && params[it.name].isNullOrEmpty() }.map { it.name }
        if (missing.isNotEmpty()) {
            return WfOutcome(false, "execution_failed", "Missing values for: ${missing.joinToString()}.")
        }
        for ((i, step) in workflow.steps.withIndex()) {
            checkStop()
            val before = device.observe()
            val acted = act(step, before) ?: return failed(step, "execution_failed", "No result")
            acted.end?.let { return it }
            val label = describe(step)
            val waited = await(step.postconditions, acted.from)
            if (waited != null) {
                rowMissingAfter(step, workflow.steps.getOrNull(i + 1), acted.from)?.let { return it }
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
        val stepsMs = now() - startedAt
        // The brink last: a repair it needed (Send renamed) counts like any other.
        val asked = brinkOutcome()
        // Pressed but not seen to work, or the press failed: never a success, no receipt,
        // so it can't say "sent" or count toward the checked runs (CLAUDE.md rule 3).
        if (asked.first == "unverified" || asked.first == "failed") {
            return WfOutcome(
                false, "brink_${asked.first}",
                "The steps before “${workflow.brink?.label}” all checked out.${asked.second}",
                brink = asked.first, repairs = repairs, stepsMs = stepsMs,
            )
        }
        val stopped = asked.first.isNotEmpty() && asked.first != "pressed"
        if (repairs.length() > 0) {
            return WfOutcome(
                true, "repaired",
                if (stopped) asked.second.trim() else "$appLabel had changed, so I repaired ${repairs.length()} step${if (repairs.length() == 1) "" else "s"} and every result was checked.${asked.second}",
                brink = asked.first, repairs = repairs, stepsMs = stepsMs,
            )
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
        return WfOutcome(
            true, "succeeded", if (stopped) asked.second.trim() else "All ${workflow.steps.size} steps ran and every result was checked.$left${asked.second}",
            receipt = receipt, brink = asked.first, stepsMs = stepsMs,
        )
    }

    /** What the brink did, and the sentence that says so. The steps before it are already
     *  checked; whatever happens here, nothing is claimed sent unless the press went
     *  through AND the brink's own postconditions held. */
    private suspend fun brinkOutcome(): Pair<String, String> {
        val b = workflow.brink ?: return "" to ""
        val label = b.label
        val ask = approve ?: return "not_asked" to " I stopped before “$label”; nothing was sent."
        // Nothing would tie an OK to one chat (no typed words, no chosen row): don't ask.
        if (typedAnchors().isEmpty() && whoAnchors().isEmpty()) {
            return "unanchored" to " I couldn't tell which chat “$label” was for, so I didn't press it. Nothing was sent."
        }
        val first = device.observe()
        val (resolved, obs, drift) = resolve(fix(b.selector), first)
        var node = resolved
        if (node == null && drift == "selector_missing") {
            // An update renamed Send's id or label: find it by what stayed, if that's unique.
            val r = relax(b.selector, obs)
            val found = r?.let { sel -> obs.nodes.singleOrNull { sel.matches(it) } }
            if (r != null && found != null && ControlWords.of("${found.id} ${found.description}").brinkable) {
                noteRepair("brink", "relaxed", b.selector, r)
                node = found
            }
        }
        if (node == null) return "gone" to " “$label” wasn't on screen, so I didn't press anything."
        if (!sendsOnly(node, obs)) return "refused" to " “$label” looked like it could pay or change something, so I didn't press it."
        if (!sameMoment(obs, obs)) {
            return "unanchored" to " I couldn't confirm the chat and draft. Nothing was sent."
        }
        val answer = ask(brinkReason(label))
        checkStop()
        when (answer) {
            is OperatorAnswer.Picked -> {}
            OperatorAnswer.Declined -> return "declined" to " You said no, so “$label” wasn't pressed and nothing was sent."
            OperatorAnswer.NoAnswer -> return "no_answer" to " Nobody answered, so “$label” wasn't pressed and nothing was sent."
        }
        var tries = 0
        while (true) {
            // The screen may have moved while the user decided: find it again, now.
            val (again, obs2, _) = resolve(fix(b.selector), device.observe())
            if (again == null) return "gone" to " “$label” wasn't on screen any more, so I didn't press anything."
            if (!sendsOnly(again, obs2)) return "refused" to " “$label” looked like it could pay or change something, so I didn't press it."
            // The OK was for this chat and these words. Unlocking and the decision screen can
            // land the phone elsewhere, so press only if the same app and typed text are still
            // showing (another chat's box won't hold this message).
            if (!sameMoment(obs, obs2)) {
                return "changed" to " The screen changed while you decided, so I didn't press “$label”. Nothing was sent."
            }
            checkStop()
            val r = device.tap(OpTarget(again.index, obs2.generation, again.windowId, obs2.app, again.selector))
            val why = r.summary.trimEnd('.')
            if (r.ok) {
                onStep("Tap “$label”", true, "tap")
                // Not cut short by STOP: it was pressed, and the user is owed what came of it.
                val waited = await(b.postconditions, obs2, countChecked = false, stoppable = false)
                return if (waited == null) {
                    "pressed" to " You said yes, so I pressed “$label” and the screen changed as expected."
                } else {
                    "unverified" to " I pressed “$label”, but couldn't confirm it went through ($waited). Please check the screen."
                }
            }
            // The shade and the decision screen closing move the screen on for a second after
            // the OK. That refusal comes before any press, so look again and ask every
            // question above again, a few times.
            if (r.code == "stale_observation" && tries < OperatorLoop.STALE_RETRIES) {
                delay(OperatorLoop.STALE_SETTLE_MS * ++tries)
                continue
            }
            if (r.code !in NOT_PRESSED) {
                onStep("Tap “$label” — not confirmed: $why", false, "tap")
                return "unverified" to " I tried to press “$label”, but the phone didn't confirm it ($why). It may have gone through, so please check before sending it again."
            }
            return "failed" to " I couldn't press “$label”: $why. Nothing was sent."
        }
    }

    /** Still the screen the user said yes about: same app, every typed value still in its
     *  box, and the person or row the skill chose still named on screen (a chat's header). */
    private fun sameMoment(asked: OpObservation, now: OpObservation): Boolean {
        // Not the window id: the decision screen and the unlock can bring the same chat back
        // as a new window. The typed words and the chosen name are what tie the OK to this
        // chat: two chats can hold the same draft, but not under the same name.
        if (now.app != workflow.packageName || now.app != asked.app) return false
        val typed = typedAnchors()
        val who = whoAnchors()
        if (typed.isEmpty() && who.isEmpty()) return false
        return typed.all { holds(it, now, null) } && who.all { key ->
            // The highest one is the chat's header: a message or a quote can say the name too,
            // in this chat or in someone else's.
            val header = asked.nodes.filter { textMatches(it, key) }.minByOrNull { it.bounds.y }
            header != null && now.nodes.any {
                textMatches(it, key) && it.id == header.id && (header.id.isNotEmpty() || it.bounds == header.bounds)
            }
        }
    }

    private fun typedAnchors(): List<WfCondition.Value> =
        workflow.steps.mapIndexedNotNull { i, step ->
            val field = step.selector ?: return@mapIndexedNotNull null
            if (step.action != "set_text") return@mapIndexedNotNull null
            val picked = workflow.steps.drop(i + 1).any {
                it.action == "tap" && step.parameter.isNotEmpty() && it.selector?.textParameter == step.parameter
            }
            val value = WfCondition.Value(field, step.parameter)
            if (picked && value in step.postconditions && ControlWords.of("${field.resourceId} ${field.contentDescription} ${field.testTag}").searchField) {
                return@mapIndexedNotNull null
            }
            value
        }

    /** The words of each value a "row whose text equals" step picked (the contact). */
    private fun whoAnchors(): List<String> =
        workflow.steps.mapNotNull { it.selector?.textParameter?.takeIf(String::isNotEmpty) }.distinct()
            .mapNotNull { params[it]?.let(::wordsKey)?.takeIf(String::isNotEmpty) }

    /** The policy judges the brink as it would a tap the model asked for: R2 at most. */
    private fun sendsOnly(node: OpNode, obs: OpObservation): Boolean {
        if (!ControlWords.of("${node.id} ${node.description} ${node.text}").brinkable) return false
        val cmd = JSONObject().put("do", "tap").put("target", node.index)
        return classifyAction("", cmd, obs, "R2").risk in setOf("R0", "R1", "R2")
    }

    /** "press “Send” in WhatsApp for Dad: “running late”": what and for whom. */
    private fun brinkReason(label: String): String {
        val who = workflow.steps.mapNotNull { it.selector?.textParameter?.takeIf(String::isNotEmpty) }
            .firstNotNullOfOrNull { params[it]?.trim()?.takeIf(String::isNotEmpty) }
        val what = typedAnchors()
            .firstNotNullOfOrNull { params[it.parameter]?.trim()?.takeIf(String::isNotEmpty) }
        return buildString {
            append("press “$label” in $appLabel")
            if (who != null) append(" for ${who.take(60)}")
            if (what != null) append(": “${what.take(80)}${if (what.length > 80) "…" else ""}”")
        }
    }

    private fun fix(s: WfSelector): WfSelector = bound(fixed[s] ?: s)

    /** The control again by its id alone, then its description alone, when it is the only
     *  one on screen. Not for a row picked by its words, or a selector with one anchor. */
    private fun relax(s: WfSelector, obs: OpObservation): WfSelector? {
        if (s.textParameter.isNotEmpty() || s.resourceId.isEmpty() || s.contentDescription.isEmpty()) return null
        if (obs.app != s.packageName) return null
        return listOf(s.copy(contentDescription = ""), s.copy(resourceId = "")).firstOrNull { c ->
            obs.nodes.count(c::matches) == 1
        }
    }

    private fun noteRepair(stepId: String, how: String, from: WfSelector, to: WfSelector) {
        fixed[from] = to
        repairs.put(
            JSONObject().put("stepId", stepId).put("how", how).put("from", selectorJson(from)).put("to", selectorJson(to)),
        )
    }

    /** What the operator is asked to do when it repairs [step]. */
    internal fun intentFor(step: WfStep): String {
        val what = step.selector?.label().orEmpty()
        val act = when (step.action) {
            "tap" -> "tap “$what”"
            "long_press" -> "long-press “$what”"
            "set_text" -> "type “${params[step.parameter].orEmpty().take(160)}” into the “$what” box"
            "press_enter" -> "press Enter in the “$what” search box"
            "scroll" -> "scroll ${step.direction}"
            else -> step.action
        }
        return "In $appLabel, on the screen showing now, $act. Do only that one step, then finish."
    }

    private fun failed(step: WfStep, kind: String, why: String, drift: String = ""): WfOutcome {
        onStep("${describe(step)} — $why", false, step.action)
        return WfOutcome(false, kind, "${describe(step)}: $why", drift)
    }

    /** How a step's action went: the outcome that ends the run (null = done), the screen it
     *  acted on, which its result is judged against, and the phone's answer if it refused. */
    private class Acted(val end: WfOutcome?, val from: OpObservation, val refused: OpResult? = null)

    /** Runs one step's action. */
    private suspend fun act(step: WfStep, before: OpObservation): Acted? {
        val direct = when (step.action) {
            "open_app" -> device.openApp(step.packageName)
            "back" -> device.back()
            "home" -> device.home()
            else -> null
        }
        if (direct?.ok == false) checkStop()
        if (direct != null) return Acted(if (direct.ok) null else failed(step, "execution_failed", direct.summary), before)
        val stored = step.selector ?: return null
        var look = before
        var tries = 0
        while (true) {
            val acted = actOn(step, stored, look)
            val r = acted.refused ?: return acted
            checkStop() // STOP cuts an action short too, and that's no fault of the app's
            // An app still drawing itself after it opened moves on between the look and the
            // press. Android refuses that before pressing anything, so look again and ask
            // everything again, a few times. Any other failure may have landed: never twice.
            if (r.code != "stale_observation" || tries >= OperatorLoop.STALE_RETRIES) {
                return Acted(failed(step, "execution_failed", r.summary), acted.from)
            }
            delay(OperatorLoop.STALE_SETTLE_MS * ++tries)
            checkStop()
            look = device.observe()
        }
    }

    /** One try at a step on a control, from [first]. */
    private suspend fun actOn(step: WfStep, stored: WfSelector, first: OpObservation): Acted {
        var selector = fix(stored)
        val typing = step.action in TYPING
        var (node, obs, drift) = resolve(selector, first, typing)
        if (node == null && drift == "selector_missing") {
            relax(fixed[stored] ?: stored, obs)?.let { r ->
                noteRepair(step.stepId, "relaxed", stored, r)
                selector = bound(r)
                node = obs.nodes.single(selector::matches)
                onStep("$appLabel renamed “${stored.label()}”; found it again", true, StepKind.INFO)
            }
        }
        // Just this step, by the operator, from the screen showing now. Not for a row picked
        // by its words: a near match could be another person.
        val repairable = stored.textParameter.isEmpty() && step.action != "wait_for"
        if (node == null && drift == "selector_missing" && repairable && repair != null && operatorRepairs < MAX_OPERATOR_REPAIRS) {
            operatorRepairs++
            onStep("$appLabel changed its layout; working out “${stored.label()}” again", true, StepKind.WAIT)
            val r = repair.invoke(step, intentFor(step))
            checkStop()
            if (r != null && !ControlWords.of("${r.resourceId} ${r.contentDescription} ${r.testTag}").consequential) {
                noteRepair(step.stepId, "operator", stored, r)
                return Acted(null, first)
            }
        }
        val n = node
        if (n == null) {
            if (drift == "selector_missing" && nothingSays(selector, obs)) return Acted(notFound(selector), obs)
            val (reason, why) = when (drift) {
                "selector_ambiguous" -> drift to "several controls match it now"
                "ui_drift" -> drift to "the screen changed: $appLabel isn't showing it"
                else -> "selector_missing" to "a button moved or was renamed, and I couldn't find it again"
            }
            return Acted(failed(step, "drift", why, reason), obs)
        }
        if (step.action == "wait_for") return Acted(null, first)
        // A row picked by its words is only as safe as the words the run supplied, and a
        // repaired control is a new one: the operator's own policy judges either as it
        // would a tap the model asked for.
        if (selector.textParameter.isNotEmpty() || stored in fixed) {
            val cmd = JSONObject().put("do", step.action).put("target", n.index)
            val risk = classifyAction("", cmd, obs, "R1").risk
            if (risk !in setOf("R0", "R1")) {
                val why = "the row it names could send, pay or change something, so a playbook won't touch it"
                return Acted(failed(step, "execution_failed", why), obs)
            }
        }
        val target = OpTarget(n.index, obs.generation, n.windowId, obs.app, n.selector)
        val r = when (step.action) {
            "tap" -> device.tap(target)
            "long_press" -> device.longPress(target)
            "set_text" -> device.setText(target, params[step.parameter].orEmpty())
            "clear_text" -> device.setText(target, "")
            "press_enter" -> device.pressEnter(target)
            "scroll" -> device.scroll(step.direction)
            else -> OpResult(false, "Unsupported action ${step.action}.")
        }
        return Acted(null, obs, r.takeIf { !it.ok })
    }

    /** [obs] shows the app, and no control on it says the words [s] picks its row by. With
     *  the words there under another id, it's the app that changed. */
    private fun nothingSays(s: WfSelector, obs: OpObservation): Boolean {
        val key = wordsKey(s.textValue)
        return s.textParameter.isNotEmpty() && key.isNotEmpty() && obs.app == s.packageName && obs.nodes.none { textMatches(it, key) }
    }

    private fun notFound(s: WfSelector): WfOutcome {
        val summary = "“${s.textValue.trim().take(60)}” isn't on screen in $appLabel, so I picked nothing."
        onStep(summary, false, StepKind.WARN)
        return WfOutcome(false, "not_found", summary)
    }

    /** [step] also waited for the row [next] picks by this run's words. When that is all
     *  that's missing and nothing says those words, a search found nobody. */
    private suspend fun rowMissingAfter(step: WfStep, next: WfStep?, before: OpObservation): WfOutcome? {
        val row = next?.selector?.takeIf { it.textParameter.isNotEmpty() }?.let(::bound) ?: return null
        val obs = device.observe()
        val start = structureDigest(before)
        val missing = step.postconditions.filterNot { holds(it, obs, start) }
        val onlyTheRow = missing.isNotEmpty() && missing.all {
            it is WfCondition.Present && it.selector == row.copy(textParameter = "", textValue = "")
        }
        return if (onlyTheRow && nothingSays(row, obs)) notFound(row) else null
    }

    /** [s] with this run's value for its text parameter, if it has one. */
    private fun bound(s: WfSelector): WfSelector =
        if (s.textParameter.isEmpty()) s else s.copy(textValue = params[s.textParameter].orEmpty())

    /** The one control [selector] names, waiting [resolveTimeoutMs] for a loading screen.
     *  Returns (node, its observation, drift reason when none). */
    private suspend fun resolve(selector: WfSelector, first: OpObservation, typing: Boolean = false): Triple<OpNode?, OpObservation, String> {
        val deadline = now() + resolveTimeoutMs
        var obs = first
        while (true) {
            checkStop()
            val named = if (obs.app == selector.packageName) obs.nodes.filter(selector::matches) else emptyList()
            val matches = if (typing) DemoMatching.typable(named, OpNode::editable) else named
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
    private suspend fun await(
        conditions: List<WfCondition>,
        before: OpObservation?,
        countChecked: Boolean = true,
        stoppable: Boolean = true,
    ): String? {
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
            if (stoppable) checkStop()
            if (now() >= deadline) {
                // The control the next step needs, renamed: found again by one anchor.
                val healed = (failing as? WfCondition.Present)?.selector
                    ?.takeIf { it !in fixed }?.let { s -> relax(s, obs)?.let { s to it } }
                if (healed != null) {
                    noteRepair("check", "relaxed", healed.first, healed.second)
                    continue
                }
                return explain(failing)
            }
            delay(pollMs)
        }
    }

    private fun unique(selector: WfSelector, obs: OpObservation, typing: Boolean = false): OpNode? {
        if (obs.app != selector.packageName) return null
        val named = obs.nodes.filter(selector::matches)
        return (if (typing) DemoMatching.typable(named, OpNode::editable) else named).singleOrNull()
    }

    internal fun holds(c: WfCondition, obs: OpObservation, startDigest: String?): Boolean = when (c) {
        is WfCondition.AppForeground -> obs.app == c.packageName
        is WfCondition.Present -> fix(c.selector).let { s -> obs.app == s.packageName && obs.nodes.any(s::matches) }
        is WfCondition.Absent -> fix(c.selector).let { s -> obs.app == s.packageName && obs.nodes.none(s::matches) }
        is WfCondition.State -> unique(fix(c.selector), obs)?.let { n ->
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
        is WfCondition.Value -> unique(fix(c.selector), obs, typing = true)?.text == params[c.parameter].orEmpty().trim().take(160)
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
        /** Repairs by the operator in one run; past that the run ends as drift. */
        const val MAX_OPERATOR_REPAIRS = 2

        /** Steps that act on a text field ([DemoMatching.typable]). */
        private val TYPING = setOf("set_text", "clear_text", "press_enter")


        fun selectorJson(s: WfSelector): JSONObject = JSONObject().put("packageName", s.packageName).apply {
            if (s.resourceId.isNotEmpty()) put("resourceId", s.resourceId)
            if (s.contentDescription.isNotEmpty()) put("contentDescription", s.contentDescription)
            if (s.testTag.isNotEmpty()) put("testTag", s.testTag)
            if (s.textParameter.isNotEmpty()) put("textEquals", JSONObject().put("parameter", s.textParameter))
        }

        /**
         * The control a repair run used, from its operator trace (OperatorTrace.finish):
         * exactly one action, of the step's own kind, that the policy judged R0/R1, on a
         * control named alone on screen that doesn't send, pay or sign in. Anything else
         * is no repair.
         */
        fun repairedSelector(step: WfStep, recording: JSONObject, packageName: String): WfSelector? {
            val events = recording.optJSONArray("events") ?: return null
            val acts = (0 until events.length()).map(events::getJSONObject).filter { it.optString("kind") != "open_app" }
            val e = acts.singleOrNull() ?: return null
            if (e.optString("kind") != step.action || e.optString("risk") !in setOf("R0", "R1")) return null
            if (e.optBoolean("password") || e.optString("package") != packageName) return null
            val t = e.optJSONObject("target") ?: return null
            if (t.optInt("count") != 1) return null
            val s = WfSelector(packageName, t.optString("resourceId"), t.optString("contentDescription"))
            if (s.resourceId.isEmpty() && s.contentDescription.isEmpty()) return null
            if (ControlWords.of("${s.resourceId} ${s.contentDescription}").consequential) return null
            return s
        }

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
