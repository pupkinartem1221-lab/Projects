package com.aiagent.app.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import java.math.BigInteger
import java.security.AlgorithmParameters
import java.security.KeyFactory
import java.security.PublicKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import java.util.concurrent.TimeUnit

/**
 * Поиск сервера после перезапуска (адрес туннеля каждый раз новый):
 *  1) подписанная запись в канале ntfy — сервер подписывает адрес своим ключом ECDSA P-256,
 *     приложение знает открытый ключ с прошлого входа, поэтому подделать адрес нельзя;
 *  2) GitHub Deployments репозитория — туда адрес публикует запуск workflow
 *     (писать туда может только владелец репозитория).
 */
class Locator(base: OkHttpClient) {
    private val http = base.newBuilder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .build()

    suspend fun healthy(url: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            http.newCall(Request.Builder().url("$url/healthz").header("Cache-Control", "no-store").build()).await().use { r ->
                r.isSuccessful && r.body?.string()?.contains("\"ok\"") == true
            }
        }.getOrDefault(false)
    }

    /** Адреса из канала ntfy с верной подписью — от новых к старым. */
    suspend fun fromNtfy(loc: LocatorInfo): List<String> = withContext(Dispatchers.IO) {
        runCatching {
            val key = publicKey(loc.key)
            val req = Request.Builder().url("${loc.base}/${loc.topic}/json?poll=1&since=12h").build()
            val text = http.newCall(req).await().use { if (it.isSuccessful) it.body?.string() ?: "" else "" }
            text.lineSequence().mapNotNull { line ->
                runCatching {
                    val ev = AppJson.parseToJsonElement(line).jsonObject
                    if (ev["event"].str() != "message") return@runCatching null
                    val m = AppJson.parseToJsonElement(ev["message"].str() ?: "").jsonObject
                    val u = m["u"].str() ?: return@runCatching null
                    val t = m["t"].lng() ?: return@runCatching null
                    val s = m["s"].str() ?: return@runCatching null
                    if (!u.startsWith("https://")) return@runCatching null
                    if (verify(key, "$u\n$t".toByteArray(), b64u(s))) t to u else null
                }.getOrNull()
            }.sortedByDescending { it.first }.map { it.second }.distinct().toList()
        }.getOrDefault(emptyList())
    }

    /** Адреса из GitHub Deployments (окружение agent-chat) — от новых к старым. */
    suspend fun fromGithub(repo: String): List<String> = withContext(Dispatchers.IO) {
        if (!Regex("^[\\w.-]+/[\\w.-]+$").matches(repo)) return@withContext emptyList()
        runCatching {
            val gh = { u: String ->
                Request.Builder().url(u).header("Accept", "application/vnd.github+json").header("X-GitHub-Api-Version", "2022-11-28").build()
            }
            val deps = http.newCall(gh("https://api.github.com/repos/$repo/deployments?environment=agent-chat&per_page=4")).await()
                .use { if (it.isSuccessful) it.body?.string() ?: "[]" else "[]" }
            val ids = AppJson.parseToJsonElement(deps).jsonArray.mapNotNull { it.jsonObject["id"].lng() }
            coroutineScope {
                ids.map { id ->
                    async {
                        runCatching {
                            val st = http.newCall(gh("https://api.github.com/repos/$repo/deployments/$id/statuses?per_page=1")).await()
                                .use { if (it.isSuccessful) it.body?.string() ?: "[]" else "[]" }
                            val s = AppJson.parseToJsonElement(st).jsonArray.firstOrNull()?.jsonObject
                            s?.takeIf { it["state"].str() == "success" }?.get("environment_url").str()?.takeIf { it.startsWith("https://") }
                        }.getOrNull()
                    }
                }.awaitAll().filterNotNull().distinct()
            }
        }.getOrDefault(emptyList())
    }

    /** Находит рабочий адрес: сначала по подписанному каналу, затем по GitHub. */
    suspend fun discover(loc: LocatorInfo?, repo: String, exclude: String? = null): String? = withTimeoutOrNull(45_000) {
        val fromSigned = loc?.let { fromNtfy(it) } ?: emptyList()
        firstHealthy(fromSigned.filter { it != exclude })?.let { return@withTimeoutOrNull it }
        firstHealthy(fromGithub(repo).filter { it != exclude })
    }

    private suspend fun firstHealthy(urls: List<String>): String? {
        for (u in urls.take(4)) {
            val n = Api.normalize(u) ?: continue
            if (healthy(n)) return n
        }
        return null
    }

    companion object {
        fun b64u(s: String): ByteArray = java.util.Base64.getUrlDecoder().decode(s.trim().trimEnd('='))

        fun publicKey(k: LocatorKey): PublicKey {
            val params = AlgorithmParameters.getInstance("EC").apply { init(ECGenParameterSpec("secp256r1")) }
                .getParameterSpec(ECParameterSpec::class.java)
            val point = ECPoint(BigInteger(1, b64u(k.x)), BigInteger(1, b64u(k.y)))
            return KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, params))
        }

        /** Подпись в формате IEEE P1363 (r‖s, по 32 байта) — переводим в DER для JCA. */
        fun verify(key: PublicKey, data: ByteArray, p1363: ByteArray): Boolean {
            if (p1363.size != 64) return false
            val der = toDer(p1363.copyOfRange(0, 32), p1363.copyOfRange(32, 64))
            return runCatching {
                Signature.getInstance("SHA256withECDSA").run { initVerify(key); update(data); verify(der) }
            }.getOrDefault(false)
        }

        private fun derInt(b: ByteArray): ByteArray {
            var i = 0
            while (i < b.size - 1 && b[i] == 0.toByte()) i++
            var v = b.copyOfRange(i, b.size)
            if (v[0].toInt() and 0x80 != 0) v = byteArrayOf(0) + v
            return byteArrayOf(0x02, v.size.toByte()) + v
        }

        fun toDer(r: ByteArray, s: ByteArray): ByteArray {
            val body = derInt(r) + derInt(s)
            return byteArrayOf(0x30, body.size.toByte()) + body
        }
    }
}
