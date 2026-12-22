import java.util.Properties

plugins { id("com.android.application") }

// Written by the builder from a validated configuration. No project code is evaluated here.
val app = Properties().apply { rootProject.file("app.properties").reader().use { load(it) } }

android {
    namespace = "io.html2apk.runtime"
    compileSdk = 36
    buildToolsVersion = "36.0.0"

    defaultConfig {
        applicationId = app.getProperty("packageId")
        minSdk = app.getProperty("minSdk").toInt()
        targetSdk = 36
        versionCode = app.getProperty("versionCode").toInt()
        versionName = app.getProperty("versionName")
    }
    signingConfigs {
        app.getProperty("keystore")?.let { path ->
            create("release") {
                storeFile = file(path)
                keyAlias = app.getProperty("keyAlias")
                storePassword = System.getenv("HTML2APK_KEYSTORE_PASSWORD")
                keyPassword = System.getenv("HTML2APK_KEY_PASSWORD") ?: storePassword
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    androidResources {
        // The default pattern drops "_*" directories, which would lose Next.js's _next folder.
        ignoreAssetsPattern = "!.svn:!.git:!.ds_store:!*.scc:!CVS:!thumbs.db:!picasa.ini:!*~"
    }
}

dependencies {
    implementation("androidx.activity:activity:1.13.1")
    implementation("androidx.webkit:webkit:1.18.0")
}
