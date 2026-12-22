package com.jarvis.phone

import java.text.Normalizer
import java.util.Locale

/**
 * The pure halves of DirectActions — picking a contact and matching a notification
 * to a person — kept free of Android types so the JVM tests can drive them.
 */
internal object DirectMatch {

    /** One phone row from ContactsContract. */
    data class PhoneRow(
        val contactId: Long,
        val name: String,
        val number: String,
        val superPrimary: Boolean,
        val mobile: Boolean,
    )

    sealed class Pick {
        data class One(val name: String, val number: String) : Pick()
        data class Ambiguous(val names: List<String>) : Pick()
        /** Nobody matched; [closest] are saved names near what was said ("did you mean"). */
        data class None(val closest: List<String> = emptyList()) : Pick()
    }

    private fun norm(s: String) = s.trim().lowercase(Locale.ROOT).replace(Regex("\\s+"), " ")

    private val DIACRITICS = Regex("[\\u0300-\\u036f]")
    private val NOT_WORD = Regex("[^\\p{L}\\p{M}\\p{N}]+")

    /**
     * A name as words to compare: any case, accents dropped ("José" is "jose"), emoji and
     * punctuation gone ("Mom ❤️" is "mom", "O'Brien" is "o brien"). Marks other than
     * Latin accents stay, so a Devanagari or Arabic name keeps its letters.
     */
    fun fold(s: String): List<String> =
        Normalizer.normalize(s, Normalizer.Form.NFD)
            .replace(DIACRITICS, "")
            .lowercase(Locale.ROOT)
            .replace(NOT_WORD, " ")
            .trim()
            .split(' ')
            .filter { it.isNotEmpty() }

    private val LEADING = setOf("my", "our", "the", "dear")
    private val APPS = setOf("whatsapp", "sms", "text", "telegram", "signal", "instagram", "messenger", "phone")

    /** What was said, without the words around the name: "my mom", "Rahul on WhatsApp". */
    fun queryWords(query: String): List<String> {
        var words = fold(query)
        while (words.size > 1 && words.first() in LEADING) words = words.drop(1)
        if (words.size > 2 && words[words.size - 2] in setOf("on", "via", "in") && words.last() in APPS) {
            words = words.dropLast(2)
        }
        return words
    }

    /**
     * What family and friends are saved as differs from what people say: "message mom"
     * when the contact is "Mummy" or "Maa". Each set is one meaning; only whole words are
     * swapped, and a match through one ranks below the same match on the words said.
     */
    private val ALIASES: List<Set<String>> = listOf(
        setOf("mom", "mum", "mummy", "mommy", "momma", "mumma", "mamma", "mother", "ma", "maa", "amma", "ammi", "aai"),
        setOf("dad", "daddy", "papa", "pappa", "father", "pa", "pops", "abba", "appa", "baba", "pitaji"),
        setOf("bro", "brother", "bhai", "bhaiya", "bhaiyya"),
        setOf("sis", "sister", "didi"),
        setOf("grandma", "granny", "grandmother", "gran", "nan"),
        setOf("grandpa", "grandfather", "gramps", "granddad", "grandad"),
        setOf("wife", "wifey"),
        setOf("husband", "hubby"),
    )

    /** The words said with one word swapped for another of the same meaning. */
    private fun aliasVariants(words: List<String>): List<List<String>> =
        words.indices.flatMap { i ->
            ALIASES.filter { words[i] in it }.flatMap { set ->
                (set - words[i]).map { other -> words.toMutableList().also { it[i] = other } }
            }
        }

    /** Edits (insert, delete, substitute, swap two neighbours) between two words. */
    fun distance(a: String, b: String): Int {
        val d = Array(a.length + 1) { IntArray(b.length + 1) }
        for (i in 0..a.length) d[i][0] = i
        for (j in 0..b.length) d[0][j] = j
        for (i in 1..a.length) for (j in 1..b.length) {
            val cost = if (a[i - 1] == b[j - 1]) 0 else 1
            d[i][j] = minOf(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1]) {
                d[i][j] = minOf(d[i][j], d[i - 2][j - 2] + 1)
            }
        }
        return d[a.length][b.length]
    }

    /** A misheard or misspelt word: same first letter, one edit (two from 7 letters). */
    private fun close(name: String, said: String): Boolean {
        if (said.length < 3 || name.isEmpty() || name[0] != said[0]) return false
        return distance(name, said) <= if (said.length >= 7) 2 else 1
    }

    /** Every word said matches a different word of the name, by [same]. */
    private fun covers(name: List<String>, said: List<String>, same: (String, String) -> Boolean): Boolean {
        fun from(k: Int, used: Set<Int>): Boolean {
            if (k == said.size) return true
            return name.indices.any { i -> i !in used && same(name[i], said[k]) && from(k + 1, used + i) }
        }
        return said.size <= name.size && from(0, emptySet())
    }

    /**
     * 0 = the whole name, 1 = every word said is a word of the name (any order),
     * 2 = every word said starts a word of the name, 3 = the name contains it,
     * 4 = every word said is a near-miss of a word of the name, -1 = no match.
     */
    private fun rankWords(name: List<String>, said: List<String>): Int {
        if (said.isEmpty() || name.isEmpty()) return -1
        val n = name.joinToString(" ")
        val q = said.joinToString(" ")
        return when {
            n == q || name.joinToString("") == said.joinToString("") -> 0
            covers(name, said) { a, b -> a == b } -> 1
            covers(name, said) { a, b -> a.startsWith(b) } -> 2
            q.length >= 3 && n.contains(q) -> 3
            covers(name, said) { a, b -> close(a, b) } -> 4
            else -> -1
        }
    }

    /** How well [name] answers [query]: [rankWords]; through an alias only a whole name
     *  or whole word counts ("mom" finds "Maa", never "Maahi"), one rank lower. */
    fun rank(name: String, query: String): Int {
        val n = fold(name)
        val direct = listOf(rankWords(n, fold(query)), rankWords(n, queryWords(query))).filter { it >= 0 }
        val aliased = aliasVariants(queryWords(query)).map { rankWords(n, it) }.filter { it in 0..1 }.map { it + 1 }
        return (direct + aliased).minOrNull() ?: -1
    }

    private fun digits(s: String) = s.filter { it.isDigit() }.takeLast(10)

    /**
     * The best contact for what the user said. Only the best rank counts: an exact
     * "Mom" beats "Mom Office", but two exact or two prefix hits are a question for the
     * user, never a guess — a message to the wrong person can't be unsent. The same
     * person saved twice (one number, two entries) is still one person.
     */
    fun pickContact(query: String, rows: List<PhoneRow>): Pick {
        val scored = rows.map { it to rank(it.name, query) }.filter { it.second >= 0 }
        if (scored.isEmpty()) return Pick.None(closest(query, rows))
        val best = scored.minOf { it.second }
        val contacts = scored.filter { it.second == best }.map { it.first }.groupBy { it.contactId }
        val chosen = contacts.values.map { numbers ->
            numbers.firstOrNull { it.superPrimary } ?: numbers.firstOrNull { it.mobile } ?: numbers.first()
        }
        if (chosen.map { digits(it.number) }.distinct().size > 1) {
            return Pick.Ambiguous(chosen.map { it.name }.distinct().take(5))
        }
        return Pick.One(chosen.first().name, chosen.first().number)
    }

    /**
     * The best of [names] for what was said, when only names are known (WhatsApp's own
     * search results): the same ranks as [pickContact], but with no number to tell two
     * entries apart, two different names at the best rank are a question, and the same
     * name twice is too (two people saved alike).
     */
    fun pickName(query: String, names: List<String>): Pick {
        val scored = names.map { it to rank(it, query) }.filter { it.second >= 0 }
        if (scored.isEmpty()) return Pick.None()
        val best = scored.minOf { it.second }
        val top = scored.filter { it.second == best }.map { it.first }
        return if (top.size == 1) Pick.One(top.single(), "") else Pick.Ambiguous(top.distinct().take(5))
    }

    /** Up to three saved names a word or two away from what was said, nearest first. */
    fun closest(query: String, rows: List<PhoneRow>): List<String> {
        val said = queryWords(query).filter { it.length >= 3 }
        if (said.isEmpty()) return emptyList()
        val limit = maxOf(1, said.maxOf { it.length } / 3)
        return rows.map { it.name }.distinct().mapNotNull { name ->
            val words = fold(name)
            val d = said.minOf { w -> words.minOfOrNull { distance(it, w) } ?: Int.MAX_VALUE }
            if (d <= limit) name to d else null
        }.sortedBy { it.second }.take(3).map { it.first }
    }

    /** A spoken or typed phone number rather than a name. */
    fun looksLikeNumber(s: String): Boolean {
        val t = s.trim()
        return t.isNotEmpty() && t.all { it.isDigit() || it in "+-() ." } && t.count { it.isDigit() } >= 5
    }

    /**
     * Emergency numbers that are too short for [looksLikeNumber] and mean the same thing
     * on any phone that dials them: 112 (every GSM phone, and India, the EU), 911, 999,
     * 000, 110/119/118, India's 100/101/102/108, France's 15/17/18. A backstop for
     * Android's own check, which needs telephony (no SIM, a tablet: it can't answer).
     * Treating one as an emergency only ever opens the dialer instead of calling.
     */
    private val WELL_KNOWN_EMERGENCY = setOf(
        "112", "911", "999", "000", "110", "118", "119", "100", "101", "102", "108", "15", "17", "18",
    )

    /** A short code ("112", "1 1 2") that is a well-known emergency number. */
    fun isWellKnownEmergencyNumber(s: String): Boolean =
        s.filterNot { it == ' ' || it == '-' }.let { it.all(Char::isDigit) && it in WELL_KNOWN_EMERGENCY }

    /** Only digits (and the spaces or dashes people put in them): a number, however short. */
    fun isDigitsOnly(s: String): Boolean =
        s.filterNot { it == ' ' || it == '-' }.let { it.isNotEmpty() && it.all(Char::isDigit) }

    /**
     * Is this notification title the person (or group)? Apps decorate it: "Mom (2
     * messages)", "Mom:". Exact after stripping that, never a substring — "Al" must not
     * reply to "Alice", and "Mom @ Family" is the Family group, not a chat with Mom.
     * Deliberately not [fold]ed: this also decides whose WhatsApp commands JARVIS runs
     * (WhatsAppInbox.senderAllowed), so it stays exactly as strict as the saved name.
     */
    fun titleMatches(title: String, person: String): Boolean {
        val p = norm(person)
        if (p.isEmpty()) return false
        val t = norm(title)
            .replace(Regex("\\s*\\(\\d+ (new )?messages?\\)$"), "")
            .removeSuffix(":")
            .trim()
        return t == p
    }

    /**
     * Whether an ordinary phone call began, judged by the phone's audio [mode] and not by the
     * intent having been accepted: with no SIM, or in airplane mode, Android takes the intent,
     * shows its own error and rings nobody. Such a refusal can touch call mode for a moment, so
     * it counts only once it has held for [HOLD_MS]. A phone already on a call ([before]) can't
     * show a second one starting. [now] and [pause] are the clock.
     */
    fun callStarted(before: Int, mode: () -> Int, now: () -> Long, pause: () -> Unit): Boolean {
        if (before == IN_CALL) return false
        val start = now()
        var since: Long? = null
        while (true) {
            val at = now()
            since = if (mode() == IN_CALL) since ?: at else null
            if (since != null && at - since >= HOLD_MS) return true
            if (since == null && at - start >= START_MS) return false
            // In and out of call mode over and over is no call either.
            if (at - start >= START_MS + HOLD_MS) return false
            pause()
        }
    }

    const val IN_CALL = 2 // AudioManager.MODE_IN_CALL
    const val START_MS = 8_000L
    const val HOLD_MS = 1_500L
}
