package com.aiagent.app.data

import android.content.Context
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Настройки приложения. Хранятся в приватном хранилище приложения (без облачного бэкапа). */
class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("ai_agent", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = sp.getString("server", "") ?: ""
        set(v) = sp.edit { putString("server", v.trim().trimEnd('/')) }

    var token: String?
        get() = sp.getString("token", null)
        set(v) = sp.edit { if (v == null) remove("token") else putString("token", v) }

    var locator: LocatorInfo?
        get() = sp.getString("locator", null)?.let { runCatching { AppJson.decodeFromString(LocatorInfo.serializer(), it) }.getOrNull() }
        set(v) = sp.edit { if (v == null) remove("locator") else putString("locator", AppJson.encodeToString(LocatorInfo.serializer(), v)) }

    var repo: String
        get() = sp.getString("repo", null) ?: com.aiagent.app.BuildConfig.DEFAULT_REPO
        set(v) = sp.edit { putString("repo", v.trim()) }

    private val _ui = MutableStateFlow(UiPrefs(
        haptics = sp.getBoolean("haptics", true),
        enterToSend = sp.getBoolean("enter_send", false),
        showReasoning = sp.getBoolean("show_reasoning", true),
        textScale = sp.getFloat("text_scale", 1f),
    ))
    val ui: StateFlow<UiPrefs> = _ui.asStateFlow()

    fun updateUi(f: (UiPrefs) -> UiPrefs) {
        val n = f(_ui.value)
        _ui.value = n
        sp.edit {
            putBoolean("haptics", n.haptics)
            putBoolean("enter_send", n.enterToSend)
            putBoolean("show_reasoning", n.showReasoning)
            putFloat("text_scale", n.textScale)
        }
    }
}

data class UiPrefs(
    val haptics: Boolean = true,
    val enterToSend: Boolean = false,
    val showReasoning: Boolean = true,
    val textScale: Float = 1f,
)
