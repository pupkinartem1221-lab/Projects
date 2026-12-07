package com.aiagent.app

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.aiagent.app.data.Phase
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Сквозной сценарий на настоящем сервере agent-chat: подключение → вход → чаты → настройки → память.
 * Запускается, только если задан AIAGENT_TEST_SERVER (адрес) — иначе пропускается.
 * Снимки экранов: app/build/outputs/roborazzi/.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-night-xxhdpi")
class UiWalkthroughTest {
    @get:Rule val rule = createEmptyComposeRule()

    private val server = System.getenv("AIAGENT_TEST_SERVER").orEmpty()
    private val password = System.getenv("AIAGENT_TEST_PASSWORD").orEmpty()

    private fun shot(name: String) {
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    private fun waitText(text: String, ms: Long = 20_000) {
        try {
            rule.waitUntil(ms) { rule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
        } catch (e: Throwable) {
            runCatching { rule.onRoot().captureRoboImage("build/outputs/roborazzi/zz_fail.png") }
            throw AssertionError("Не дождались текста «$text»", e)
        }
    }

    @Test fun walkthrough() {
        assumeTrue("AIAGENT_TEST_SERVER и AIAGENT_TEST_PASSWORD не заданы", server.isNotBlank() && password.isNotBlank())
        val app = ApplicationProvider.getApplicationContext<AgentApp>()
        ActivityScenario.launch(MainActivity::class.java).use {
            // 1. Экран подключения
            rule.runOnUiThread { app.connection.changeServer() }
            waitText("Ввести адрес вручную")
            Thread.sleep(800)
            shot("01_connect")
            rule.onNodeWithText("Ввести адрес вручную").performClick()
            waitText("Подключиться")
            rule.onNode(hasText("Адрес сервера")).performTextInput(server)
            rule.onNodeWithText("Подключиться").performClick()

            // 2. Вход
            rule.waitUntil(30_000) { app.connection.phase.value is Phase.NeedLogin }
            waitText("Пароль")
            shot("02_login")
            rule.onNode(hasText("Пароль")).performTextInput(password)
            rule.onNodeWithText("Войти").performClick()

            // 3. Главный экран
            rule.waitUntil(30_000) { app.connection.phase.value == Phase.Ready }
            rule.waitUntil(10_000) { rule.onAllNodes(hasContentDescription("Меню")).fetchSemanticsNodes().isNotEmpty() }
            Thread.sleep(1500); rule.waitForIdle()
            shot("03_home")

            // 4. Список чатов и открытый чат
            rule.onNodeWithContentDescription("Меню").performClick()
            waitText("Настройки")
            Thread.sleep(800); rule.waitForIdle()
            shot("04_drawer")
            rule.onAllNodesWithText("Тест")[0].performClick()
            waitText("Привет")
            Thread.sleep(1500); rule.waitForIdle()
            shot("05_chat")

            // 5. Настройки
            rule.onNodeWithContentDescription("Меню").performClick()
            waitText("Настройки")
            Thread.sleep(800); rule.waitForIdle()
            rule.onNodeWithText("Настройки").performClick()
            waitText("Ваш сервер")
            Thread.sleep(1200); rule.waitForIdle()
            shot("06_settings")
            rule.onNodeWithContentDescription("Назад").performClick()

            // 6. Память
            rule.onNodeWithContentDescription("Меню").performClick()
            waitText("Память агента")
            Thread.sleep(800); rule.waitForIdle()
            rule.onNodeWithText("Память агента").performClick()
            waitText("Kotlin")
            Thread.sleep(800); rule.waitForIdle()
            shot("07_memory")
        }
    }
}
