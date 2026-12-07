package com.aiagent.app.data

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

sealed interface Phase {
    data object Booting : Phase
    data class Searching(val message: String) : Phase
    data class NeedServer(val error: String?, val retryAt: Long = 0) : Phase
    data class NeedLogin(val url: String) : Phase
    data object Ready : Phase
}

/**
 * Подключение к серверу: поиск адреса, вход, восстановление связи после перезапуска сервера.
 */
class Connection(
    private val prefs: Prefs,
    private val api: Api,
    private val locator: Locator,
    private val scope: CoroutineScope,
) {
    private val _phase = MutableStateFlow<Phase>(Phase.Booting)
    val phase: StateFlow<Phase> = _phase.asStateFlow()

    /** true — связь потеряна, идёт переподключение (интерфейс остаётся открытым). */
    private val _offline = MutableStateFlow(false)
    val offline: StateFlow<Boolean> = _offline.asStateFlow()

    private val _reconnected = MutableSharedFlow<Unit>(extraBufferCapacity = 4)
    val reconnected: SharedFlow<Unit> = _reconnected.asSharedFlow()

    private val _me = MutableStateFlow<MeResp?>(null)
    val me: StateFlow<MeResp?> = _me.asStateFlow()

    private var bootJob: Job? = null
    private var healJob: Job? = null

    init {
        api.onOffline = { if (_phase.value == Phase.Ready) heal() }
        api.onUnauthorized = {
            if (_phase.value == Phase.Ready) {
                prefs.token = null
                _phase.value = Phase.NeedLogin(prefs.serverUrl)
            }
        }
    }

    fun boot() {
        if (bootJob?.isActive == true) return
        bootJob = scope.launch { bootLoop() }
    }

    private suspend fun bootLoop() {
        var attempt = 0
        while (true) {
            val saved = prefs.serverUrl
            if (saved.isNotEmpty()) {
                _phase.value = Phase.Searching(if (attempt == 0) "Подключаюсь к серверу…" else "Повторное подключение…")
                if (locator.healthy(saved) && checkAuth()) return
            }
            _phase.value = Phase.Searching("Ищу сервер…")
            val found = locator.discover(prefs.locator, prefs.repo, exclude = saved.ifEmpty { null })
            if (found != null) {
                prefs.serverUrl = found
                if (checkAuth()) return
            }
            attempt++
            val wait = (10_000L * attempt).coerceAtMost(30_000L)
            _phase.value = Phase.NeedServer(
                if (saved.isEmpty() && prefs.locator == null) null
                else "Сервер сейчас недоступен — возможно, он перезапускается. Это занимает 1–3 минуты.",
                System.currentTimeMillis() + wait,
            )
            delay(wait)
        }
    }

    /** true — фаза определена (вход или готово). false — сервер не ответил. */
    private suspend fun checkAuth(): Boolean {
        val me = runCatching { api.me() }.getOrNull() ?: return false
        _me.value = me
        if (me.authenticated) {
            me.locator?.let { prefs.locator = it }
            _offline.value = false
            _phase.value = Phase.Ready
        } else {
            _phase.value = Phase.NeedLogin(prefs.serverUrl)
        }
        return true
    }

    /** Ручной ввод адреса. Возвращает текст ошибки или null. */
    suspend fun useServer(input: String): String? {
        val url = Api.normalize(input)
            ?: return if (input.trim().startsWith("http://", ignoreCase = true)) "Для адресов в интернете нужен https://" else "Некорректный адрес"
        if (!locator.healthy(url)) return "Сервер по этому адресу не отвечает"
        bootJob?.cancel()
        prefs.serverUrl = url
        if (!checkAuth()) return "Сервер не ответил"
        return null
    }

    fun retryNow() {
        bootJob?.cancel()
        bootJob = scope.launch { bootLoop() }
    }

    /** Вход по паролю. Возвращает текст ошибки или null. */
    suspend fun login(password: String): String? = try {
        prefs.token = api.login(password)
        if (checkAuth() && _phase.value == Phase.Ready) null else "Не удалось войти"
    } catch (e: ApiException) {
        e.message
    } catch (e: OfflineException) {
        "Нет связи с сервером"
    }

    suspend fun logout(all: Boolean = false) {
        if (all) runCatching { api.logoutAll() } else api.logout()
        prefs.token = null
        _phase.value = Phase.NeedLogin(prefs.serverUrl)
    }

    fun changeServer() {
        bootJob?.cancel()
        healJob?.cancel()
        _phase.value = Phase.NeedServer(null)
    }

    /** Связь пропала в рабочем режиме: ищем сервер заново, интерфейс остаётся на месте. */
    fun heal() {
        if (healJob?.isActive == true) return
        _offline.value = true
        healJob = scope.launch {
            var n = 0
            while (_phase.value == Phase.Ready) {
                val cur = prefs.serverUrl
                if (cur.isNotEmpty() && locator.healthy(cur)) {
                    if (runCatching { api.me() }.getOrNull()?.authenticated == true) break
                }
                val found = locator.discover(prefs.locator, prefs.repo, exclude = cur)
                if (found != null) {
                    prefs.serverUrl = found
                    val me = runCatching { api.me() }.getOrNull()
                    if (me != null) {
                        _me.value = me
                        if (!me.authenticated) { _phase.value = Phase.NeedLogin(found); _offline.value = false; return@launch }
                        break
                    }
                }
                n++
                delay((4_000L * n).coerceAtMost(15_000L))
            }
            _offline.value = false
            _reconnected.tryEmit(Unit)
        }
    }

    suspend fun refreshMe() {
        runCatching { api.me() }.getOrNull()?.let { m ->
            _me.value = m
            m.locator?.let { prefs.locator = it }
        }
    }
}
