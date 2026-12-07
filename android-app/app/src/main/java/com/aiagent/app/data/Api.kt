package com.aiagent.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import okio.source
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Ошибка, которую вернул сервер (есть HTTP-код и понятный текст). */
class ApiException(val code: Int, message: String) : IOException(message)

/** Сервер недоступен (сеть, туннель, перезапуск). */
class OfflineException(cause: Throwable?) : IOException("Нет связи с сервером", cause)

suspend fun Call.await(): Response = suspendCancellableCoroutine { cont ->
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) { if (cont.isActive) cont.resumeWithException(e) }
        override fun onResponse(call: Call, response: Response) { cont.resume(response) }
    })
    cont.invokeOnCancellation { runCatching { cancel() } }
}

private val JSON = "application/json; charset=utf-8".toMediaType()
private val OCTET = "application/octet-stream".toMediaType()

class Api(private val prefs: Prefs) {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(120, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    /** Для потока событий: сервер шлёт «пинг» каждые 15 с, поэтому 45 с тишины — обрыв. */
    val sse: OkHttpClient = http.newBuilder().readTimeout(45, TimeUnit.SECONDS).build()

    /** Вызывается, когда сервер не отвечает или сессия истекла. */
    var onOffline: (() -> Unit)? = null
    var onUnauthorized: (() -> Unit)? = null

    val base: String get() = prefs.serverUrl

    fun url(path: String): String = "$base/api$path"

    fun request(path: String, absolute: Boolean = false): Request.Builder {
        val b = Request.Builder().url(if (absolute) path else url(path))
            .header("X-Requested-With", "agent-chat")
            .header("User-Agent", "AI-agent-Android/${com.aiagent.app.BuildConfig.VERSION_NAME}")
        prefs.token?.let { b.header("Authorization", "Bearer $it") }
        return b
    }

    private suspend fun exec(b: Request.Builder, client: OkHttpClient = http): String = withContext(Dispatchers.IO) {
        val resp = try {
            client.newCall(b.build()).await()
        } catch (e: IOException) {
            onOffline?.invoke()
            throw OfflineException(e)
        }
        resp.use { r ->
            val body = r.body?.string() ?: ""
            if (!r.isSuccessful) {
                // Туннель без сервера (502/503/504/530) — сервер перезапускается.
                if (r.code in setOf(502, 503, 504, 521, 522, 523, 530) && !body.trimStart().startsWith("{")) {
                    onOffline?.invoke()
                    throw OfflineException(null)
                }
                if (r.code == 401) onUnauthorized?.invoke()
                val msg = runCatching { AppJson.parseToJsonElement(body).jsonObject["error"].str() }.getOrNull()
                throw ApiException(r.code, msg ?: "Ошибка сервера (${r.code})")
            }
            body
        }
    }

    private suspend fun <T> get(path: String, ser: KSerializer<T>): T = AppJson.decodeFromString(ser, exec(request(path)))
    private suspend fun getObj(path: String): JsonObject = AppJson.parseToJsonElement(exec(request(path))).jsonObject
    private suspend fun send(method: String, path: String, body: JsonObject = JsonObject(emptyMap())): String =
        exec(request(path).method(method, body.toString().toRequestBody(JSON)))

    // ----- Вход -----
    suspend fun me(): MeResp = get("/me", MeResp.serializer())

    suspend fun login(password: String): String {
        val body = buildJsonObject { put("password", password) }
        val r = exec(request("/login").header("x-token-mode", "1").post(body.toString().toRequestBody(JSON)))
        return AppJson.parseToJsonElement(r).jsonObject["token"].str() ?: throw ApiException(500, "Сервер не выдал токен")
    }

    suspend fun logout() { runCatching { send("POST", "/logout") } }
    suspend fun logoutAll() { send("POST", "/logout-all") }

    suspend fun status(): StatusResp = get("/status", StatusResp.serializer())
    suspend fun models(): ModelsResp = get("/models", ModelsResp.serializer())
    suspend fun settings(): Defaults = get("/settings", SettingsResp.serializer()).defaults
    suspend fun saveSettings(d: Defaults): Defaults {
        val body = AppJson.encodeToJsonElement(Defaults.serializer(), d).jsonObject
        return AppJson.decodeFromString(SettingsResp.serializer(), send("PUT", "/settings", body)).defaults
    }

    // ----- Чаты -----
    suspend fun conversations(q: String = ""): List<Conversation> {
        val path = if (q.isBlank()) "/conversations" else "/conversations?q=" + java.net.URLEncoder.encode(q, "UTF-8")
        val o = getObj(path)
        return AppJson.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(Conversation.serializer()), o["conversations"] ?: kotlinx.serialization.json.JsonArray(emptyList()))
    }

    suspend fun createConversation(mode: String, model: String): Conversation {
        val r = send("POST", "/conversations", buildJsonObject { put("mode", mode); if (model.isNotBlank()) put("model", model) })
        return AppJson.decodeFromJsonElement(Conversation.serializer(), AppJson.parseToJsonElement(r).jsonObject["conversation"]!!)
    }

    data class ConvFull(val conversation: Conversation, val messages: List<Msg>, val running: Boolean)

    suspend fun conversation(id: String): ConvFull {
        val o = getObj("/conversations/$id")
        return ConvFull(
            AppJson.decodeFromJsonElement(Conversation.serializer(), o["conversation"]!!),
            Parse.messages(o["messages"].arr()),
            o["running"].bool() == true,
        )
    }

    suspend fun patchConversation(id: String, patch: JsonObject): Conversation {
        val r = send("PATCH", "/conversations/$id", patch)
        return AppJson.decodeFromJsonElement(Conversation.serializer(), AppJson.parseToJsonElement(r).jsonObject["conversation"]!!)
    }

    fun settingsJson(s: ConvSettings): JsonObject = AppJson.encodeToJsonElement(ConvSettings.serializer(), s).jsonObject

    suspend fun deleteConversation(id: String) { send("DELETE", "/conversations/$id") }

    private fun contentBody(text: String, images: List<String>, messageId: Long? = null) = buildJsonObject {
        put("content", text)
        putJsonArray("images") { images.forEach { add(JsonPrimitive(it)) } }
        if (messageId != null) put("messageId", messageId)
    }

    suspend fun sendMessage(id: String, text: String, images: List<String>) { send("POST", "/conversations/$id/messages", contentBody(text, images)) }
    suspend fun edit(id: String, messageId: Long, text: String, images: List<String>) { send("POST", "/conversations/$id/edit", contentBody(text, images, messageId)) }
    suspend fun regenerate(id: String) { send("POST", "/conversations/$id/regenerate") }
    suspend fun continueRun(id: String) { send("POST", "/conversations/$id/continue") }
    suspend fun stop(id: String) { send("POST", "/conversations/$id/stop") }

    fun eventsRequest(id: String, from: Int): Request = request("/conversations/$id/events?from=$from").header("Accept", "text/event-stream").build()

    suspend fun exportMarkdown(id: String): String = exec(request("/conversations/$id/export"))

    // ----- Файлы -----
    private fun q(p: String) = java.net.URLEncoder.encode(p, "UTF-8")

    suspend fun files(id: String, path: String): FileList = get("/conversations/$id/files?path=${q(path)}&depth=1", FileList.serializer())
    suspend fun file(id: String, path: String): FilePreview = get("/conversations/$id/file?path=${q(path)}", FilePreview.serializer())
    suspend fun deleteFile(id: String, path: String) { exec(request("/conversations/$id/file?path=${q(path)}").delete(JsonObject(emptyMap()).toString().toRequestBody(JSON))) }
    suspend fun mkdir(id: String, path: String) { send("POST", "/conversations/$id/mkdir", buildJsonObject { put("path", path) }) }

    suspend fun upload(id: String, path: String, length: Long, open: () -> InputStream): String {
        val body = object : RequestBody() {
            override fun contentType() = OCTET
            override fun contentLength() = length
            override fun writeTo(sink: BufferedSink) { open().source().use { sink.writeAll(it) } }
        }
        val r = exec(request("/conversations/$id/upload?path=${q(path)}").put(body))
        return AppJson.parseToJsonElement(r).jsonObject["path"].str() ?: path
    }

    fun downloadUrl(id: String, path: String, dir: Boolean): String =
        url("/conversations/$id/${if (dir) "archive" else "download"}?path=${q(path)}")

    // ----- Память -----
    suspend fun memories(): List<Memory> {
        val o = getObj("/memory")
        return AppJson.decodeFromJsonElement(kotlinx.serialization.builtins.ListSerializer(Memory.serializer()), o["memories"] ?: kotlinx.serialization.json.JsonArray(emptyList()))
    }
    suspend fun addMemory(text: String) { send("POST", "/memory", buildJsonObject { put("text", text) }) }
    suspend fun updateMemory(id: Long, text: String) { send("PATCH", "/memory/$id", buildJsonObject { put("text", text) }) }
    suspend fun deleteMemory(id: Long) { send("DELETE", "/memory/$id") }

    companion object {
        /** localhost, частные IPv4-сети (10/8, 172.16/12, 192.168/16, 100.64/10), *.local, IPv6 ::1 и fc00::/7. */
        fun isLocalHost(host: String): Boolean {
            val h = host.lowercase().trim('[', ']')
            if (h == "localhost" || h.endsWith(".local") || h == "::1" || h.startsWith("fc") || h.startsWith("fd")) return true
            val p = h.split('.').mapNotNull { it.toIntOrNull() }
            if (p.size != 4 || h.count { it == '.' } != 3) return false
            return p[0] == 127 || p[0] == 10 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && p[1] in 16..31) || (p[0] == 100 && p[1] in 64..127)
        }

        /** Приводит введённый адрес к виду https://host[:port]. */
        fun normalize(input: String): String? {
            var s = input.trim().trimEnd('/')
            if (s.isEmpty()) return null
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "https://$s"
            val u = s.toHttpUrlOrNull() ?: return null
            // Открытый HTTP — только для своего компьютера и локальной сети; в интернет — только HTTPS.
            if (u.scheme == "http" && !isLocalHost(u.host)) return null
            val port = if ((u.scheme == "https" && u.port == 443) || (u.scheme == "http" && u.port == 80)) "" else ":${u.port}"
            return "${u.scheme}://${u.host}$port"
        }
    }
}
