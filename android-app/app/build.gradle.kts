import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

// Подпись релиза: keystore.properties (не хранится в git) или переменные окружения.
val signProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun sign(key: String, env: String): String? = signProps.getProperty(key) ?: System.getenv(env)

android {
    namespace = "com.aiagent.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.aiagent.app"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        // Репозиторий, в Deployments которого сервер публикует свой адрес (первый вход без ввода адреса).
        buildConfigField("String", "DEFAULT_REPO", "\"pupkinartem1221-lab/Projects\"")
    }

    signingConfigs {
        create("release") {
            val store = sign("storeFile", "AIAGENT_STORE_FILE")
            if (store != null) {
                storeFile = file(store)
                storePassword = sign("storePassword", "AIAGENT_STORE_PASSWORD")
                keyAlias = sign("keyAlias", "AIAGENT_KEY_ALIAS")
                keyPassword = sign("keyPassword", "AIAGENT_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            val rel = signingConfigs.getByName("release")
            signingConfig = if (rel.storeFile != null) rel else signingConfigs.getByName("debug")
        }
        debug {
            applicationIdSuffix = ".debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources.excludes += setOf("/META-INF/{AL2.0,LGPL2.1}", "META-INF/versions/9/OSGI-INF/MANIFEST.MF")
    }
    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all {
                it.maxHeapSize = "768m"
                it.jvmArgs("-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1")
                // Снимки экранов (Roborazzi) и кэш Robolectric — вне репозитория.
                it.systemProperty("roborazzi.test.record", "true")
                it.systemProperty("roborazzi.record.filePathStrategy", "relativePathFromRoborazziContextOutputDirectory")
                it.systemProperty("robolectric.logging.enabled", "false")
                System.getenv("AIAGENT_TEST_HOME")?.let { h -> it.systemProperty("user.home", h) }
                System.getenv("AIAGENT_TEST_SERVER")?.let { v -> it.environment("AIAGENT_TEST_SERVER", v) }
                System.getenv("AIAGENT_TEST_TMP")?.let { t -> it.systemProperty("java.io.tmpdir", t) }
                // Для запуска тестов отдельной JVM (без Gradle в памяти): AIAGENT_DUMP_CP=путь.
                System.getenv("AIAGENT_DUMP_CP")?.let { out -> val t = it; t.doFirst { t.project.file(out).writeText(t.classpath.asPath) } }
            }
        }
    }
    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

dependencies {
    val bom = platform("androidx.compose:compose-bom:2025.12.01")
    implementation(bom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.compose.foundation:foundation")

    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.core:core-splashscreen:1.0.1")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.9.4")
    implementation("androidx.lifecycle:lifecycle-process:2.9.4")

    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")

    implementation("org.commonmark:commonmark:0.26.0")
    implementation("org.commonmark:commonmark-ext-gfm-tables:0.26.0")
    implementation("org.commonmark:commonmark-ext-gfm-strikethrough:0.26.0")
    implementation("org.commonmark:commonmark-ext-autolink:0.26.0")

    debugImplementation("androidx.compose.ui:ui-tooling")

    testImplementation("junit:junit:4.13.2")
    // UI-тесты на JVM: Robolectric + Compose + снимки экранов Roborazzi.
    testImplementation(bom)
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("androidx.test.ext:junit:1.3.0")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("io.github.takahirom.roborazzi:roborazzi:1.81.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-compose:1.81.0")
}
