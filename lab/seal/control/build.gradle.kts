plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.jarvis.sealprobe"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.jarvis.sealprobe"
        versionCode = 1
        minSdk = 28
        targetSdk = 36
    }
    sourceSets.getByName("main").assets.srcDir("../src/main/assets")
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    kotlinOptions { jvmTarget = "1.8" }
}
