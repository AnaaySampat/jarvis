package com.jarvis.phone

/**
 * The paper a document is saved on (ArtifactViewer.print): US Letter where it is the custom,
 * A4 everywhere else. Left to the print service, an Indian phone got Letter (device run
 * 2026-12-17). The list is CLDR's (common/supplemental/supplementalData.xml, measurementData:
 * `<paperSize type="US-Letter" territories="BZ CA CL CO CR GT MX NI PA PH PR SV US VE"/>`,
 * A4 for "001", the world).
 */
object PaperSize {
    private val LETTER = setOf("BZ", "CA", "CL", "CO", "CR", "GT", "MX", "NI", "PA", "PH", "PR", "SV", "US", "VE")

    /** True for a country (ISO 3166 alpha-2, any case) that uses US Letter; A4 otherwise,
     *  and when the country is unknown. */
    fun isLetter(country: String?): Boolean = country?.trim()?.uppercase() in LETTER
}
