package com.aiagent.app

import com.aiagent.app.data.Api
import com.aiagent.app.data.AppJson
import com.aiagent.app.data.Conversation
import com.aiagent.app.data.Defaults
import com.aiagent.app.data.Locator
import com.aiagent.app.data.LocatorKey
import com.aiagent.app.data.MeResp
import com.aiagent.app.data.Memory
import com.aiagent.app.data.ModelsResp
import com.aiagent.app.data.Parse
import com.aiagent.app.data.SettingsResp
import com.aiagent.app.data.StatusResp
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Проверка разбора настоящих ответов сервера agent-chat (снятых с локального экземпляра). */
class ProtocolTest {
    private fun fx(name: String) = javaClass.classLoader!!.getResource("fixtures/$name")!!.readText()
    private fun obj(name: String) = AppJson.parseToJsonElement(fx(name)).jsonObject

    @Test fun me() {
        val me = AppJson.decodeFromString(MeResp.serializer(), fx("me.json"))
        assertTrue(me.authenticated)
        assertEquals("2.0.0", me.server?.version)
        assertEquals(2, me.server?.api)
        assertNull(me.shutdownAt)
        assertNull(me.locator)
    }

    @Test fun statusModelsSettings() {
        assertFalse(AppJson.decodeFromString(StatusResp.serializer(), fx("status.json")).docker)
        val m = AppJson.decodeFromString(ModelsResp.serializer(), fx("models.json"))
        assertEquals(3, m.models.size)
        assertEquals("qwen", m.models[0].ownedBy)
        val s = AppJson.decodeFromString(SettingsResp.serializer(), fx("settings.json")).defaults
        assertEquals("agent", s.mode)
        assertEquals(16000, s.settings.maxTokens)
        assertEquals(60, s.settings.maxSteps)
        assertNull(s.settings.temperature)
        // Обратная сериализация — в именах сервера.
        val back = AppJson.encodeToJsonElement(Defaults.serializer(), s).jsonObject["settings"]!!.jsonObject
        assertTrue("max_tokens" in back && "reasoning_effort" in back && "system_prompt" in back && "max_steps" in back)
    }

    @Test fun conversationsAndMessages() {
        val list = AppJson.decodeFromJsonElement(ListSerializer(Conversation.serializer()), obj("list.json")["conversations"]!!)
        assertEquals(1, list.size)
        assertFalse(list[0].running)
        val patched = AppJson.decodeFromJsonElement(Conversation.serializer(), obj("patch.json")["conversation"]!!)
        assertTrue(patched.pinned)
        assertEquals("Тест", patched.title)

        val c = obj("conv.json")
        val conv = AppJson.decodeFromJsonElement(Conversation.serializer(), c["conversation"]!!)
        assertEquals("chat", conv.mode)
        assertEquals(16000, conv.settings?.maxTokens)
        val msgs = Parse.messages(c["messages"]!!.jsonArray)
        assertEquals(listOf("user", "assistant"), msgs.map { it.role })
        assertTrue(msgs[0].text.startsWith("Привет"))
        assertTrue(msgs[1].text.isNotBlank())
        assertNotNull(msgs[1].id)
    }

    @Test fun memory() {
        val mem = AppJson.decodeFromJsonElement(ListSerializer(Memory.serializer()), obj("memory.json")["memories"]!!)
        assertEquals(1, mem.size)
        assertEquals("Пользователь любит Kotlin", mem[0].text)
        assertTrue(mem[0].createdAt > 0)
    }

    /** Повтор потока SSE: склейка дельт должна дать тот же текст, что сохранён в истории. */
    @Test fun sseStream() {
        val events = fx("events.txt").split("\n\n").map { it.trim() }.filter { it.startsWith("data:") }
            .map { AppJson.parseToJsonElement(it.removePrefix("data:").trim()).jsonObject }
        val types = events.map { it["type"]!!.jsonPrimitive.content }
        assertEquals("run_start", types.first())
        assertEquals("run_end", types.last())
        assertTrue("assistant_done" in types)
        val text = events.filter { it["type"]!!.jsonPrimitive.content == "delta" }
            .joinToString("") { it["data"]!!.jsonObject["content"]?.jsonPrimitive?.content ?: "" }
        val saved = Parse.messages(obj("conv.json")["messages"]!!.jsonArray).last().text
        assertEquals(saved, text)
        val seqs = events.map { it["seq"]!!.jsonPrimitive.content.toInt() }
        assertEquals(seqs.sorted(), seqs)
    }

    @Test fun locatorSignature() {
        val key = Locator.publicKey(LocatorKey(
            x = "sFxn5lF9NFlXdj28wMcZLJYzenqsp-y4aXACtyCIutg",
            y = "QN72v-l3z7zWrGA2HzJK5soRmGfpvRF7yTzsRuYIScQ",
        ))
        val sig = Locator.b64u("46i4YPuM4RuNYGX5lD7eaDEOmeFSI2LBeqNfKKgYzHK_ur9PuIv3hHaod8aYNyucgOwOV70mpQDmuPxZUC88dw")
        val u = "https://abc-def.trycloudflare.com"
        assertTrue(Locator.verify(key, "$u\n1796664995798".toByteArray(), sig))
        // Подмена адреса или времени — подпись не проходит.
        assertFalse(Locator.verify(key, "https://evil.example.com\n1796664995798".toByteArray(), sig))
        assertFalse(Locator.verify(key, "$u\n1796664995799".toByteArray(), sig))
    }

    @Test fun normalizeServerUrl() {
        assertEquals("https://abc.trycloudflare.com", Api.normalize(" abc.trycloudflare.com/ "))
        assertEquals("https://x.lhr.life", Api.normalize("https://x.lhr.life:443/"))
        assertEquals("http://192.168.1.5:3000", Api.normalize("http://192.168.1.5:3000"))
        assertEquals("http://127.0.0.1:3000", Api.normalize("http://127.0.0.1:3000"))
        assertNull(Api.normalize("http://example.com"))      // открытый HTTP в интернет запрещён
        assertNull(Api.normalize("http://8.8.8.8:3000"))
        assertNull(Api.normalize(""))
        assertNull(Api.normalize("   "))
    }
}
