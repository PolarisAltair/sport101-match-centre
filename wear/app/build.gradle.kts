plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("org.jetbrains.kotlin.plugin.compose")
}

android {
  namespace = "ae.sport101.refwatch"
  compileSdk = 35

  defaultConfig {
    applicationId = "ae.sport101.refwatch"
    minSdk = 30          // Wear OS 3 and later (Galaxy Watch 4 onwards, Pixel Watch, TicWatch, etc.)
    targetSdk = 35
    // Each upload to Google Play needs a higher versionCode: ./gradlew bundleRelease -PversionCode=2 -PversionName=1.1
    versionCode = (project.findProperty("versionCode") as String?)?.toInt() ?: 1
    versionName = (project.findProperty("versionName") as String?) ?: "1.0"
  }

  // Release signing with the Google Play upload key. The key file and its password never live in the project:
  // set them in the Terminal before building (see README, "Give it to referees").
  signingConfigs {
    create("upload") {
      System.getenv("UPLOAD_KEYSTORE")?.let { storeFile = file(it) }
      storePassword = System.getenv("UPLOAD_KEY_PASSWORD")
      keyAlias = System.getenv("UPLOAD_KEY_ALIAS") ?: "upload"
      keyPassword = System.getenv("UPLOAD_KEY_PASSWORD")
    }
  }

  buildTypes {
    release {
      isMinifyEnabled = false
      if (System.getenv("UPLOAD_KEYSTORE") != null) signingConfig = signingConfigs.getByName("upload")
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  buildFeatures { compose = true }
}

kotlin {
  compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
  val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
  implementation(composeBom)
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.foundation:foundation")
  implementation("androidx.activity:activity-compose:1.9.3")
  implementation("androidx.core:core-ktx:1.15.0")
  implementation("androidx.wear.compose:compose-material:1.4.1")
  implementation("androidx.wear.compose:compose-foundation:1.4.1")
  implementation("androidx.wear:wear-ongoing:1.0.0")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
  implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
}
