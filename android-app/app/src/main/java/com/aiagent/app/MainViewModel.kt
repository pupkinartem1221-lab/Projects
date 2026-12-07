package com.aiagent.app

import android.app.Application
import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.aiagent.app.data.ApiException
import com.aiagent.app.data.AppJson
import com.aiagent.app.data.Attachment
import com.aiagent.app.data.Attachments
import com.aiagent.app.data.Conversation
import com.aiagent.app.data.ConvSettings
import com.aiagent.app.data.Defaults
import com.aiagent.app.data.FileList
import com.aiagent.app.data.FilePreview
import com.aiagent.app.data.Memory
import com.aiagent.app.data.ModelInfo
import com.aiagent.app.data.Msg
import com.aiagent.app.data.MsgMeta
import com.aiagent.app.data.OfflineException
import com.aiagent.app.data.Parse
import com.aiagent.app.data.Phase
import com.aiagent.app.data.StatusResp
import com.aiagent.app.data.SubAgent
import com.aiagent.app.data.TEXT_EXT
import com.aiagent.app.data.ToolCall
import com.aiagent.app.data.arr
import com.aiagent.app.data.await
import com.aiagent.app.data.bool
import com.aiagent.app.data.fmtSize
import com.aiagent.app.data.lng
import com.aiagent.app.data.obj
import com.aiagent.app.data.str
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.FlowPreview
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.io.IOException

data class LiveTool(val output: String = "", val progress: String = "", val agents: List<SubAgent>? = null)

data class ChatUi(
    val conv: Conversation? = null,
    val messages: List<Msg> = emptyList(),
    val running: Boolean = false,
    val loading: Boolean = false,
    val sending: Boolean = false,
    val liveTools: Map<String, LiveTool> = emptyMap(),
    val error: String? = null,
)

data class FilesUi(
    val convId: String? = null,
    val dir: String = "/workspace",
    val list: FileList? = null,
    val loading: Boolean = false,
    val error: String? = null,
    val busy: String? = null,
)

sealed interface UiEvent {
    data class Toast(val text: String, val error: Boolean = false) : UiEvent
    data object RunFinished : UiEvent
}

class MainViewModel(app: Application) : AndroidViewModel(app) {
    private val a = app as AgentApp
    val api = a.api
    val conn = a.connection
    val prefs = a.prefs

    private val _conversations = MutableStateFlow<List<Conversation>>(emptyList())
    val conversations: StateFlow<List<Conversation>> = _conversations.asStateFlow()
    val listLoading = MutableStateFlow(false)
    val query = MutableStateFlow("")

    val models = MutableStateFlow<List<ModelInfo>>(emptyList())
    val defaults = MutableStateFlow(Defaults())
    val status = MutableStateFlow<StatusResp?>(null)

    private val _chat = MutableStateFlow(ChatUi())
    val chat: StateFlow<ChatUi> = _chat.asStateFlow()

    /** Режим и модель для нового (ещё не созданного) чата. */
    val newMode = MutableStateFlow("agent")
    val newModel = MutableStateFlow("")

    val draft = MutableStateFlow("")
    val attachments = MutableStateFlow<List<Attachment>>(emptyList())
    val preparing = MutableStateFlow(0)

    val files = MutableStateFlow(FilesUi())
    val memories = MutableStateFlow<List<Memory>?>(null)

    private val _events = MutableSharedFlow<UiEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<UiEvent> = _events.asSharedFlow()

    fun toast(text: String, error: Boolean = false) { _events.tryEmit(UiEvent.Toast(text, error)) }

    private fun fail(e: Throwable) {
        if (e is CancellationException) throw e
        if (e is OfflineException) toast("Нет связи с сервером — переподключаюсь…", true)
        else toast(e.message ?: "Ошибка", true)
    }

    init {
        viewModelScope.launch {
            conn.phase.collect { if (it == Phase.Ready) refreshAll() }
        }
        viewModelScope.launch {
            conn.reconnected.collect {
                refreshAll()
                _chat.value.conv?.let { c -> reload(c.id) }
            }
        }
        @OptIn(FlowPreview::class)
        viewModelScope.launch {
            query.drop(1).debounce(250).distinctUntilChanged().collect { loadConversations() }
        }
    }

    fun refreshAll() {
        viewModelScope.launch { loadConversations() }
        viewModelScope.launch {
            runCatching { api.settings() }.onSuccess { d ->
                defaults.value = d
                if (_chat.value.conv == null) { newMode.value = d.mode; newModel.value = d.model }
            }
        }
        viewModelScope.launch { runCatching { api.models() }.onSuccess { r -> models.value = r.models.sortedBy { it.id.lowercase() } } }
        viewModelScope.launch { runCatching { api.status() }.onSuccess { status.value = it } }
        viewModelScope.launch { conn.refreshMe() }
    }

    suspend fun loadConversations() {
        listLoading.value = true
        try {
            _conversations.value = api.conversations(query.value)
        } catch (e: Exception) {
            if (e is CancellationException) throw e
        } finally {
            listLoading.value = false
        }
    }

    // =================== Чат ===================
    private var streamJob: Job? = null
    private var currentCall: okhttp3.Call? = null
    private var lastSeq = -1
    private var base: List<Msg> = emptyList()

    private class LiveA(val key: String) {
        val text = StringBuilder()
        val reasoning = StringBuilder()
        val calls = sortedMapOf<Int, ToolCall>()
        var done: Msg? = null
        fun snapshot(): Msg = done ?: Msg(
            id = null, role = "assistant", text = text.toString(), reasoning = reasoning.toString(),
            toolCalls = calls.values.toList(), live = true, localKey = key,
        )
    }

    private val live = mutableListOf<Any>() // LiveA | Msg
    private val tools = mutableMapOf<String, LiveTool>()
    private val notices = mutableListOf<String>()
    private var pubJob: Job? = null

    fun newChat() {
        stopStream()
        base = emptyList(); live.clear(); tools.clear()
        _chat.value = ChatUi()
        newMode.value = defaults.value.mode
        newModel.value = defaults.value.model
        files.value = FilesUi()
    }

    fun openConversation(id: String) {
        if (_chat.value.conv?.id == id && !_chat.value.loading) return
        stopStream()
        base = emptyList(); live.clear(); tools.clear()
        _chat.value = ChatUi(conv = _conversations.value.firstOrNull { it.id == id }, loading = true)
        files.value = FilesUi(convId = id)
        viewModelScope.launch { reload(id) }
    }

    private suspend fun reload(id: String) {
        try {
            val full = api.conversation(id)
            if (_chat.value.conv?.id != id) return
            stopStream()
            live.clear(); tools.clear()
            if (full.running) {
                val lastUser = full.messages.indexOfLast { it.role == "user" }
                base = full.messages.take(lastUser + 1)
                beginLive(id)
            } else {
                base = full.messages
            }
            _chat.update { it.copy(conv = full.conversation, loading = false, running = full.running, error = null) }
            publish()
        } catch (e: ApiException) {
            if (e.code == 404) { toast("Чат не найден", true); newChat(); loadConversations() }
            else _chat.update { it.copy(loading = false, error = e.message) }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            _chat.update { it.copy(loading = false, error = "Нет связи с сервером") }
        }
    }

    fun retryLoad() { _chat.value.conv?.let { c -> _chat.update { it.copy(loading = true, error = null) }; viewModelScope.launch { reload(c.id) } } }

    private fun beginLive(id: String) {
        live.clear(); tools.clear(); notices.clear()
        lastSeq = -1
        _chat.update { it.copy(running = true) }
        stream(id, 0)
    }

    private fun stopStream() {
        streamJob?.cancel(); streamJob = null
        currentCall?.cancel(); currentCall = null
    }

    private fun stream(id: String, from: Int) {
        stopStream()
        streamJob = viewModelScope.launch {
            var ended = false
            try {
                withContext(Dispatchers.IO) {
                    val call = api.sse.newCall(api.eventsRequest(id, from))
                    currentCall = call
                    call.await().use { r ->
                        if (!r.isSuccessful) throw IOException("HTTP ${r.code}")
                        val src = r.body!!.source()
                        val data = StringBuilder()
                        while (isActive) {
                            val line = src.readUtf8Line() ?: break
                            if (line.isEmpty()) {
                                if (data.isNotEmpty()) {
                                    val raw = data.toString(); data.setLength(0)
                                    val ev = runCatching { AppJson.parseToJsonElement(raw).jsonObject }.getOrNull() ?: continue
                                    val type = ev["type"].str() ?: continue
                                    if (type == "run_end" || type == "idle") ended = true
                                    withContext(Dispatchers.Main) { handle(id, ev) }
                                    if (ended) break
                                }
                            } else if (line.startsWith("data:")) {
                                data.append(line.substring(5).trimStart())
                            }
                        }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
            }
            if (ended || !_chat.value.running || _chat.value.conv?.id != id) return@launch
            // Обрыв посреди ответа — переподключаемся с того же места.
            var wait = 1200L
            while (isActive && _chat.value.conv?.id == id && _chat.value.running) {
                delay(wait)
                try {
                    val full = api.conversation(id)
                    if (!full.running) { finishRun(id); return@launch }
                    stream(id, lastSeq + 1)
                    return@launch
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    wait = (wait * 2).coerceAtMost(10_000)
                }
            }
        }
    }

    private fun handle(id: String, ev: JsonObject) {
        if (_chat.value.conv?.id != id) return
        val seq = (ev["seq"].lng() ?: -1).toInt()
        if (seq >= 0 && seq <= lastSeq) return
        if (seq >= 0) lastSeq = seq
        val d = ev["data"].obj() ?: JsonObject(emptyMap())
        fun lastA(): LiveA? = (live.lastOrNull() as? LiveA)?.takeIf { it.done == null }
        when (ev["type"].str()) {
            "idle", "run_end" -> { finishRun(id); return }
            "assistant_start" -> live.add(LiveA("live-$seq"))
            "delta" -> {
                val m = lastA() ?: return
                d["content"].str()?.let(m.text::append)
                d["reasoning"].str()?.let(m.reasoning::append)
                d["toolCall"].obj()?.let { tc ->
                    val idx = (tc["index"].lng() ?: 0).toInt()
                    m.calls[idx] = ToolCall("live-$idx", tc["name"].str() ?: "", tc["arguments"].str() ?: "")
                }
            }
            "assistant_done" -> {
                val m = lastA() ?: return
                val calls = Parse.toolCalls(d["toolCalls"].arr())
                m.done = Msg(
                    id = d["messageId"].lng(), role = "assistant", text = m.text.toString(), reasoning = m.reasoning.toString(),
                    toolCalls = calls.ifEmpty { m.calls.values.toList() },
                    meta = MsgMeta(usage = Parse.usage(d["usage"].obj()), finish = d["finish"].str(), aborted = d["aborted"].bool() == true),
                    localKey = m.key,
                )
            }
            "tool_start" -> d["id"].str()?.let { tools[it] = LiveTool() }
            "tool_progress" -> d["id"].str()?.let { tid -> tools[tid]?.let { tools[tid] = it.copy(progress = d["text"].str() ?: "") } }
            "tool_output" -> d["id"].str()?.let { tid ->
                tools[tid]?.let { t ->
                    var out = t.output + (d["chunk"].str() ?: "")
                    if (out.length > 60_000) out = "…" + out.takeLast(50_000)
                    tools[tid] = t.copy(output = out)
                }
            }
            "subagents" -> d["id"].str()?.let { tid -> tools[tid]?.let { tools[tid] = it.copy(agents = d["agents"].arr()?.let(Parse::agents)) } }
            "tool_done" -> {
                val tid = d["id"].str() ?: return
                live.add(Msg(id = d["messageId"].lng(), role = "tool", text = d["content"].str() ?: "", toolCallId = tid, meta = Parse.meta(d["meta"].obj()), localKey = "tool-$seq"))
                tools.remove(tid)
            }
            "error" -> live.add(Msg(id = null, role = "assistant", text = "", meta = MsgMeta(error = d["message"].str() ?: "Ошибка"), localKey = "err-$seq"))
            "notice" -> d["text"].str()?.let(notices::add)
            "title" -> d["title"].str()?.let { t ->
                _chat.update { it.copy(conv = it.conv?.copy(title = t)) }
                _conversations.update { l -> l.map { if (it.id == id) it.copy(title = t) else it } }
            }
            "files_changed" -> if (files.value.convId == id) scheduleFilesRefresh()
            "memory_changed" -> { toast("Агент обновил долговременную память"); memories.value?.let { viewModelScope.launch { loadMemories() } } }
        }
        schedulePublish()
    }

    private fun schedulePublish() {
        if (pubJob?.isActive == true) return
        pubJob = viewModelScope.launch { delay(45); publish() }
    }

    private fun publish() {
        val msgs = base + live.map { if (it is LiveA) it.snapshot() else it as Msg }
        _chat.update { it.copy(messages = msgs, liveTools = tools.toMap()) }
    }

    private fun finishRun(id: String) {
        if (!_chat.value.running && streamJob == null) return
        stopStream()
        pubJob?.cancel()
        val ns = notices.toList()
        publish()
        _chat.update { it.copy(running = false) }
        _events.tryEmit(UiEvent.RunFinished)
        viewModelScope.launch {
            reload(id)
            if (ns.isNotEmpty() && _chat.value.conv?.id == id) {
                val idx = base.indexOfLast { it.role == "assistant" }
                if (idx >= 0) {
                    base = base.toMutableList().also { it[idx] = it[idx].copy(meta = it[idx].meta.copy(notice = ns.joinToString(" "))) }
                    publish()
                }
            }
            loadConversations()
            if (files.value.convId == id) refreshFiles()
        }
    }

    // ----- Отправка -----
    fun addAttachments(uris: List<Uri>) {
        val ctx = getApplication<Application>()
        val room = 12 - attachments.value.size
        if (room <= 0) { toast("Не больше 12 вложений", true); return }
        uris.take(room).forEach { uri ->
            preparing.update { it + 1 }
            viewModelScope.launch {
                try {
                    val att = withContext(Dispatchers.IO) { Attachments.prepare(ctx, uri) }
                    attachments.update { it + att }
                } catch (e: Exception) {
                    toast("Не удалось прочитать файл: ${e.message}", true)
                } finally {
                    preparing.update { it - 1 }
                }
            }
        }
    }

    fun removeAttachment(id: String) { attachments.update { l -> l.filterNot { it.id == id } } }

    fun send() {
        val c0 = _chat.value
        if (c0.running || c0.sending || preparing.value > 0) return
        val text = draft.value.trim()
        val atts = attachments.value
        if (text.isEmpty() && atts.isEmpty()) return
        if (atts.count { it.isImage } > 8) { toast("Не больше 8 изображений в одном сообщении", true); return }
        _chat.update { it.copy(sending = true) }
        viewModelScope.launch {
            try {
                val conv = c0.conv ?: api.createConversation(newMode.value, newModel.value).also { nc ->
                    _chat.update { it.copy(conv = nc) }
                    _conversations.update { listOf(nc) + it }
                    files.value = FilesUi(convId = nc.id)
                }
                var finalText = text
                val images = atts.filter { it.isImage }.mapNotNull { it.dataUrl }
                val uploaded = mutableListOf<String>()
                val ctx = getApplication<Application>()
                for (att in atts.filter { !it.isImage }) {
                    if (conv.mode == "agent") {
                        val p = "/workspace/uploads/${att.name}"
                        api.upload(conv.id, p, att.size) { ctx.contentResolver.openInputStream(att.uri) ?: throw IOException("Файл недоступен") }
                        uploaded += "$p (${fmtSize(att.size)})"
                    } else {
                        if (!TEXT_EXT.containsMatchIn(att.name) || att.size > 400 * 1024) {
                            throw IOException("В режиме «Чат» можно прикреплять только текстовые файлы до 400 КБ (${att.name}). Переключитесь в режим «Агент».")
                        }
                        val content = withContext(Dispatchers.IO) { ctx.contentResolver.openInputStream(att.uri)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: "" }
                        val ext = att.name.substringAfterLast('.', "")
                        finalText += "\n\nФайл ${att.name}:\n```$ext\n$content\n```"
                    }
                }
                if (uploaded.isNotEmpty()) finalText += "\n\nЗагруженные файлы:\n" + uploaded.joinToString("\n") { "- $it" }
                api.sendMessage(conv.id, finalText, images)
                draft.value = ""
                attachments.value = emptyList()
                base = base + Msg(id = null, role = "user", text = finalText, images = images, localKey = "u${System.nanoTime()}")
                beginLive(conv.id)
                publish()
                _conversations.update { l -> l.map { if (it.id == conv.id) it.copy(running = true, updatedAt = System.currentTimeMillis()) else it } }
            } catch (e: Exception) {
                fail(e)
            } finally {
                _chat.update { it.copy(sending = false) }
            }
        }
    }

    fun stop() {
        val c = _chat.value.conv ?: return
        viewModelScope.launch { runCatching { api.stop(c.id) }.onFailure(::fail) }
    }

    fun regenerate() {
        val c = _chat.value.conv ?: return
        if (_chat.value.running) return
        viewModelScope.launch {
            try {
                api.regenerate(c.id)
                val lastUser = base.indexOfLast { it.role == "user" }
                base = base.take(lastUser + 1)
                beginLive(c.id); publish()
            } catch (e: Exception) { fail(e) }
        }
    }

    fun continueRun() {
        val c = _chat.value.conv ?: return
        if (_chat.value.running) return
        viewModelScope.launch {
            try {
                api.continueRun(c.id)
                base = base + Msg(id = null, role = "user", text = "Продолжай.", localKey = "u${System.nanoTime()}")
                beginLive(c.id); publish()
            } catch (e: Exception) { fail(e) }
        }
    }

    fun edit(m: Msg, text: String) {
        val c = _chat.value.conv ?: return
        val mid = m.id ?: return
        if (_chat.value.running || text.isBlank()) return
        viewModelScope.launch {
            try {
                api.edit(c.id, mid, text, m.images)
                base = base.takeWhile { it.key != m.key } + m.copy(id = null, text = text, localKey = "u${System.nanoTime()}")
                beginLive(c.id); publish()
            } catch (e: Exception) { fail(e) }
        }
    }

    // ----- Настройки чата -----
    fun setMode(mode: String) {
        val c = _chat.value.conv
        if (c == null) { newMode.value = mode; return }
        patchCurrent(buildJsonObject { put("mode", mode) })
    }

    fun setModel(model: String) {
        val c = _chat.value.conv
        if (c == null) { newModel.value = model; return }
        patchCurrent(buildJsonObject { put("model", model) })
    }

    fun setConvSettings(s: ConvSettings) {
        patchCurrent(buildJsonObject { put("settings", api.settingsJson(s)) })
    }

    private fun patchCurrent(p: JsonObject) {
        val c = _chat.value.conv ?: return
        viewModelScope.launch {
            try {
                val nc = api.patchConversation(c.id, p)
                _chat.update { it.copy(conv = nc) }
                _conversations.update { l -> l.map { if (it.id == nc.id) nc.copy(running = it.running) else it } }
            } catch (e: Exception) { fail(e) }
        }
    }

    fun rename(id: String, title: String) = patch(id, buildJsonObject { put("title", title) })
    fun pin(id: String, pinned: Boolean) = patch(id, buildJsonObject { put("pinned", pinned) })

    private fun patch(id: String, p: JsonObject) {
        viewModelScope.launch {
            try {
                val nc = api.patchConversation(id, p)
                if (_chat.value.conv?.id == id) _chat.update { it.copy(conv = nc) }
                loadConversations()
            } catch (e: Exception) { fail(e) }
        }
    }

    fun delete(id: String) {
        viewModelScope.launch {
            try {
                api.deleteConversation(id)
                if (_chat.value.conv?.id == id) newChat()
                _conversations.update { l -> l.filterNot { it.id == id } }
                toast("Чат удалён")
            } catch (e: Exception) { fail(e) }
        }
    }

    suspend fun exportMarkdown(): String? {
        val c = _chat.value.conv ?: return null
        return try { api.exportMarkdown(c.id) } catch (e: Exception) { fail(e); null }
    }

    // =================== Настройки по умолчанию ===================
    fun saveDefaults(d: Defaults) {
        viewModelScope.launch {
            try {
                defaults.value = api.saveSettings(d)
                if (_chat.value.conv == null) { newMode.value = defaults.value.mode; newModel.value = defaults.value.model }
                toast("Настройки сохранены")
            } catch (e: Exception) { fail(e) }
        }
    }

    // =================== Файлы ===================
    private var filesJob: Job? = null

    fun openDir(dir: String) {
        val id = _chat.value.conv?.id ?: return
        files.update { it.copy(convId = id, dir = dir, loading = true, error = null) }
        filesJob?.cancel()
        filesJob = viewModelScope.launch {
            try {
                val l = api.files(id, dir)
                files.update { if (it.convId == id) it.copy(list = l, dir = l.dir, loading = false) else it }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                files.update { it.copy(loading = false, error = e.message ?: "Ошибка") }
            }
        }
    }

    fun refreshFiles() = openDir(files.value.dir)

    private var filesTimer: Job? = null
    private fun scheduleFilesRefresh() {
        filesTimer?.cancel()
        filesTimer = viewModelScope.launch { delay(500); refreshFiles() }
    }

    suspend fun preview(path: String): FilePreview? {
        val id = _chat.value.conv?.id ?: return null
        return try { api.file(id, path) } catch (e: Exception) { fail(e); null }
    }

    fun uploadFiles(uris: List<Uri>) {
        val id = _chat.value.conv?.id ?: return
        val ctx = getApplication<Application>()
        val dir = files.value.dir
        viewModelScope.launch {
            var ok = 0
            for (uri in uris) {
                val (name, size) = Attachments.meta(ctx, uri)
                files.update { it.copy(busy = "Загружаю $name…") }
                try {
                    api.upload(id, "${dir.trimEnd('/')}/$name", size) { ctx.contentResolver.openInputStream(uri) ?: throw IOException("Файл недоступен") }
                    ok++
                } catch (e: Exception) { fail(e) }
            }
            files.update { it.copy(busy = null) }
            if (ok > 0) toast(if (ok == 1) "Файл загружен" else "Загружено файлов: $ok")
            refreshFiles()
        }
    }

    fun mkdir(name: String) {
        val id = _chat.value.conv?.id ?: return
        val n = Attachments.safeName(name)
        viewModelScope.launch {
            try { api.mkdir(id, "${files.value.dir.trimEnd('/')}/$n"); refreshFiles() } catch (e: Exception) { fail(e) }
        }
    }

    fun deleteFile(path: String) {
        val id = _chat.value.conv?.id ?: return
        viewModelScope.launch {
            try { api.deleteFile(id, path); toast("Удалено"); refreshFiles() } catch (e: Exception) { fail(e) }
        }
    }

    /** Скачивание через системный загрузчик (уведомление, папка «Загрузки»). */
    fun download(path: String, isDir: Boolean) {
        val id = _chat.value.conv?.id ?: return
        val ctx = getApplication<Application>()
        val name = (if (path == "/workspace") "workspace" else path.substringAfterLast('/')).let { if (isDir) "$it.tar.gz" else it }
        try {
            val req = DownloadManager.Request(Uri.parse(api.downloadUrl(id, path, isDir)))
                .addRequestHeader("Authorization", "Bearer ${prefs.token}")
                .addRequestHeader("X-Requested-With", "agent-chat")
                .setTitle(name)
                .setDescription("AI agent")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            if (Build.VERSION.SDK_INT >= 29) req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "AI agent/$name")
            else req.setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, name)
            (ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
            toast("Скачивание: $name")
        } catch (e: Exception) {
            toast("Не удалось начать скачивание: ${e.message}", true)
        }
    }

    // =================== Память ===================
    suspend fun loadMemories() {
        try { memories.value = api.memories() } catch (e: Exception) { fail(e); if (memories.value == null) memories.value = emptyList() }
    }

    fun addMemory(text: String) = viewModelScope.launch {
        try { api.addMemory(text); loadMemories() } catch (e: Exception) { fail(e) }
    }

    fun updateMemory(id: Long, text: String) = viewModelScope.launch {
        try { api.updateMemory(id, text); loadMemories() } catch (e: Exception) { fail(e) }
    }

    fun deleteMemory(id: Long) = viewModelScope.launch {
        try { api.deleteMemory(id); loadMemories() } catch (e: Exception) { fail(e) }
    }

    // =================== Аккаунт ===================
    fun logout(all: Boolean) = viewModelScope.launch {
        newChat()
        _conversations.value = emptyList()
        memories.value = null
        conn.logout(all)
    }

    override fun onCleared() {
        stopStream()
        super.onCleared()
    }
}
