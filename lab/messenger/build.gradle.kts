plugins {
    id("com.android.application") version "8.11.0"
}

android {
    namespace = "com.whatsapp"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.whatsapp"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1"
    }
    buildTypes.getByName("release") { isMinifyEnabled = false }
}

androidComponents {
    beforeVariants(selector().withBuildType("release")) { it.enable = false }
}
