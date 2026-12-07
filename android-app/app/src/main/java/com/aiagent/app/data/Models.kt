package com.aiagent.app.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.longOrNull

val AppJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    isLenient = true
    coerceInputValues = true
    explicitNulls = true
}

@Serializable
data class ConvSettings(
    val temperature: Double? = null,
    @SerialName("max_tokens") val maxTokens: Int = 16000,
    @SerialName("reasoning_effort") val reasoningEffort: String = "default",
    @SerialName("system_prompt") val systemPrompt: String = "",
    val network: Boolean = true,
    @SerialName("max_steps") val maxSteps: Int = 60,
)

@Serializable
data class Conversation(
    val id: String,
    val title: String = "",
    val mode: String = "agent",
    val model: String = "",
    val pinned: Boolean = false,
    @SerialName("created_at") val createdAt: Long = 0,
    @SerialName("updated_at") val updatedAt: Long = 0,
    val running: Boolean = false,
    val settings: ConvSettings? = null,
)

@Serializable data class ModelInfo(val id: String, @SerialName("owned_by") val ownedBy: String? = null)
@Serializable data class ModelsResp(val models: List<ModelInfo> = emptyList(), val default: String? = null)
@Serializable data class Defaults(val mode: String = "agent", val model: String = "", val settings: ConvSettings = ConvSettings())
@Serializable data class SettingsResp(val defaults: Defaults = Defaults())
@Serializable data class Memory(val id: Long, val text: String, @SerialName("created_at") val createdAt: Long = 0)

@Serializable
data class FileItem(val path: String, val name: String, val type: String = "file", val size: Long = 0, val mtime: Double = 0.0)

@Serializable
data class FileList(val dir: String = "/workspace", val items: List<FileItem> = emptyList(), val truncated: Boolean = false)

@Serializable
data class FilePreview(
    val path: String = "",
    val kind: String = "text",
    val size: Long = 0,
    val truncated: Boolean = false,
    val text: String? = null,
    val dataUrl: String? = null,
    val ext: String? = null,
)

@Serializable data class LocatorKey(val kty: String = "EC", val crv: String = "P-256", val x: String, val y: String)
@Serializable data class LocatorInfo(val base: String, val topic: String, val key: LocatorKey)
@Serializable data class ServerInfo(val version: String = "", val api: Int = 0)

@Serializable
data class MeResp(
    val authenticated: Boolean = false,
    val authRequired: Boolean = true,
    val runMode: String? = null,
    val shutdownAt: Long? = null,
    val server: ServerInfo? = null,
    val locator: LocatorInfo? = null,
)

@Serializable
data class StatusResp(val docker: Boolean = false, val runMode: String? = null, val shutdownAt: Long? = null)

// ---------- Сообщения (формат гибкий, поэтому разбираем вручную) ----------

data class ToolCall(val id: String, val name: String, val arguments: String)
data class SubAgentStep(val tool: String, val sum: String, val ok: Boolean?)
data class SubAgent(
    val name: String,
    val task: String,
    val status: String,
    val steps: Int,
    val current: String,
    val log: List<SubAgentStep>,
    val durationMs: Long?,
    val report: String,
)

data class Usage(val prompt: Long, val completion: Long, val total: Long)

data class MsgMeta(
    val model: String? = null,
    val finish: String? = null,
    val error: String? = null,
    val aborted: Boolean = false,
    val ok: Boolean? = null,
    val exitCode: Long? = null,
    val durationMs: Long? = null,
    val usage: Usage? = null,
    val agents: List<SubAgent>? = null,
    val notice: String? = null,
)

data class Msg(
    val id: Long?,
    val role: String,
    val text: String,
    val images: List<String> = emptyList(),
    val reasoning: String = "",
    val toolCalls: List<ToolCall> = emptyList(),
    val toolCallId: String? = null,
    val name: String? = null,
    val meta: MsgMeta = MsgMeta(),
    val createdAt: Long = 0,
    val live: Boolean = false,
    val localKey: String = "",
) {
    val key: String get() = id?.let { "m$it" } ?: localKey
}

internal fun JsonElement?.str(): String? = (this as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull
internal fun JsonElement?.lng(): Long? = (this as? JsonPrimitive)?.let { it.longOrNull ?: it.doubleOrNull?.toLong() }
internal fun JsonElement?.bool(): Boolean? = (this as? JsonPrimitive)?.booleanOrNull
internal fun JsonElement?.obj(): JsonObject? = this as? JsonObject
internal fun JsonElement?.arr(): JsonArray? = this as? JsonArray

object Parse {
    fun messages(arr: JsonArray?): List<Msg> = arr?.mapNotNull { it.obj()?.let(::msg) } ?: emptyList()

    fun msg(o: JsonObject): Msg {
        val c = o["content"]
        var text = ""
        val images = mutableListOf<String>()
        when (c) {
            is JsonPrimitive -> text = c.contentOrNull ?: ""
            is JsonArray -> c.forEach { part ->
                val p = part.obj() ?: return@forEach
                when (p["type"].str()) {
                    "text" -> text += p["text"].str() ?: ""
                    "image_url" -> p["image_url"].obj()?.get("url").str()?.let(images::add)
                }
            }
            else -> {}
        }
        return Msg(
            id = o["id"].lng(),
            role = o["role"].str() ?: "assistant",
            text = text,
            images = images,
            reasoning = o["reasoning"].str() ?: "",
            toolCalls = toolCalls(o["tool_calls"].arr()),
            toolCallId = o["tool_call_id"].str(),
            name = o["name"].str(),
            meta = meta(o["meta"].obj()),
            createdAt = o["created_at"].lng() ?: 0,
        )
    }

    fun toolCalls(arr: JsonArray?): List<ToolCall> = arr?.mapNotNull { e ->
        val o = e.obj() ?: return@mapNotNull null
        val f = o["function"].obj()
        ToolCall(o["id"].str() ?: "", f?.get("name").str() ?: "", f?.get("arguments").str() ?: "")
    } ?: emptyList()

    fun usage(o: JsonObject?): Usage? = o?.let {
        Usage(it["prompt_tokens"].lng() ?: 0, it["completion_tokens"].lng() ?: 0, it["total_tokens"].lng() ?: 0)
    }

    fun meta(o: JsonObject?): MsgMeta {
        if (o == null) return MsgMeta()
        return MsgMeta(
            model = o["model"].str(),
            finish = o["finish"].str(),
            error = o["error"].str(),
            aborted = o["aborted"].bool() == true,
            ok = o["ok"].bool(),
            exitCode = o["exitCode"].lng(),
            durationMs = o["durationMs"].lng(),
            usage = usage(o["usage"].obj()),
            agents = o["agents"].arr()?.let(::agents),
            notice = o["notice"].str(),
        )
    }

    fun agents(arr: JsonArray): List<SubAgent> = arr.mapNotNull { e ->
        val a = e.obj() ?: return@mapNotNull null
        SubAgent(
            name = a["name"].str() ?: "",
            task = a["task"].str() ?: "",
            status = a["status"].str() ?: "wait",
            steps = (a["steps"].lng() ?: 0).toInt(),
            current = a["current"].str() ?: "",
            log = a["log"].arr()?.mapNotNull { l ->
                val x = l.obj() ?: return@mapNotNull null
                SubAgentStep(x["tool"].str() ?: "", x["sum"].str() ?: "", x["ok"].bool())
            } ?: emptyList(),
            durationMs = a["durationMs"].lng(),
            report = a["report"].str() ?: "",
        )
    }
}
