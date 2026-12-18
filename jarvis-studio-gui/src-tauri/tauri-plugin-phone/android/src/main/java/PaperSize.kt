package com.jarvis.phone

import android.icu.util.LocaleData
import android.icu.util.ULocale
import android.os.Build
import androidx.annotation.RequiresApi
import java.util.Locale

/**
 * The paper a document is saved on (ArtifactViewer.print): the one the user's locale uses.
 * Left to the print service, an Indian phone got Letter (device run 2026-12-17).
 *
 * Android 9+ says it itself: ICU's `LocaleData.getPaperSize`, from the CLDR data the phone
 * carries. Older phones use [LETTER], CLDR's own Letter list
 * (common/supplemental/supplementalData.xml, measurementData:
 * `<paperSize type="US-Letter" territories="BZ CA CL CO CR GT MX NI PA PH PR SV US VE"/>`,
 * A4 for "001", the world).
 */
object PaperSize {
    private val LETTER = setOf("BZ", "CA", "CL", "CO", "CR", "GT", "MX", "NI", "PA", "PH", "PR", "SV", "US", "VE")

    /** US Letter in millimetres, as ICU gives it (height, width); CLDR's only other paper is A4. */
    private const val LETTER_HEIGHT_MM = 279
    private const val LETTER_WIDTH_MM = 216

    /**
     * True when [locale]'s paper is US Letter. [sdk] and [platform] (ICU's paper for a locale,
     * height and width in mm) are parameters so the JVM tests can stand in for the phone.
     */
    fun isLetter(
        locale: Locale,
        sdk: Int = Build.VERSION.SDK_INT,
        platform: (Locale) -> Pair<Int, Int> = ::icuPaper,
    ): Boolean {
        if (sdk >= Build.VERSION_CODES.P) {
            runCatching { platform(locale) }.getOrNull()?.let { (height, width) ->
                return height == LETTER_HEIGHT_MM && width == LETTER_WIDTH_MM
            }
        }
        return isLetterCountry(locale.country)
    }

    /** Before Android 9 (and if ICU fails): a country (ISO 3166 alpha-2, any case) in CLDR's
     *  Letter list; A4 otherwise, and when the country is unknown. */
    fun isLetterCountry(country: String?): Boolean = country?.trim()?.uppercase() in LETTER

    @RequiresApi(Build.VERSION_CODES.P)
    private fun icuPaper(locale: Locale): Pair<Int, Int> =
        LocaleData.getPaperSize(ULocale.forLocale(locale)).let { it.height to it.width }
}
