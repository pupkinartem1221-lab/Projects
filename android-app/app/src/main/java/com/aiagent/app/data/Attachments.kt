package com.aiagent.app.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.util.UUID

data class Attachment(
    val id: String = UUID.randomUUID().toString(),
    val uri: Uri,
    val name: String,
    val size: Long,
    val mime: String,
    val isImage: Boolean,
    val dataUrl: String? = null,
    val thumb: Bitmap? = null,
)

val TEXT_EXT = Regex("\\.(txt|md|csv|tsv|json|jsonl|xml|html?|css|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|bash|zsh|ps1|ya?ml|toml|ini|cfg|conf|env|sql|log|tex|srt|vtt)$", RegexOption.IGNORE_CASE)

object Attachments {
    private const val MAX_SIDE = 2048
    private const val MAX_DATA = 5_500_000

    fun meta(ctx: Context, uri: Uri): Pair<String, Long> {
        var name = uri.lastPathSegment?.substringAfterLast('/') ?: "file"
        var size = -1L
        runCatching {
            ctx.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getString(0)?.let { name = it }
                    if (!c.isNull(1)) size = c.getLong(1)
                }
            }
        }
        return safeName(name) to size
    }

    fun safeName(n: String): String = n.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "_").trim().ifEmpty { "file" }.take(120)

    /** Готовит вложение. Картинки уменьшаются до 2048 px и кодируются в data URL. */
    fun prepare(ctx: Context, uri: Uri): Attachment {
        val (name, size0) = meta(ctx, uri)
        val mime = ctx.contentResolver.getType(uri) ?: "application/octet-stream"
        val size = if (size0 >= 0) size0 else runCatching { ctx.contentResolver.openInputStream(uri)?.use { it.available().toLong() } ?: 0L }.getOrDefault(0L)
        if (!mime.startsWith("image/") || mime == "image/svg+xml") {
            return Attachment(uri = uri, name = name, size = size, mime = mime, isImage = false)
        }
        val bmp = decode(ctx, uri) ?: return Attachment(uri = uri, name = name, size = size, mime = mime, isImage = false)
        val keepPng = mime == "image/png" && size in 1..1_500_000 && bmp.width <= MAX_SIDE && bmp.height <= MAX_SIDE
        val out = ByteArrayOutputStream()
        var quality = 88
        val type: String
        if (keepPng) {
            bmp.compress(Bitmap.CompressFormat.PNG, 100, out); type = "image/png"
        } else {
            do {
                out.reset()
                bmp.compress(Bitmap.CompressFormat.JPEG, quality, out)
                quality -= 12
            } while (out.size() > MAX_DATA * 3 / 4 && quality > 30)
            type = "image/jpeg"
        }
        val data = "data:$type;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        val thumb = Bitmap.createScaledBitmap(bmp, 160, (160f * bmp.height / bmp.width).toInt().coerceAtLeast(1), true)
        return Attachment(uri = uri, name = name, size = out.size().toLong(), mime = type, isImage = true, dataUrl = data, thumb = thumb)
    }

    private fun decode(ctx: Context, uri: Uri): Bitmap? = runCatching {
        if (Build.VERSION.SDK_INT >= 28) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(ctx.contentResolver, uri)) { d, info, _ ->
                val w = info.size.width; val h = info.size.height
                val s = maxOf(w, h).toFloat() / MAX_SIDE
                if (s > 1f) d.setTargetSize((w / s).toInt(), (h / s).toInt())
                d.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            }
        } else {
            val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, o) }
            var sample = 1
            while (maxOf(o.outWidth, o.outHeight) / sample > MAX_SIDE * 2) sample *= 2
            val b = ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
                ?: return@runCatching null
            val s = maxOf(b.width, b.height).toFloat() / MAX_SIDE
            if (s > 1f) Bitmap.createScaledBitmap(b, (b.width / s).toInt(), (b.height / s).toInt(), true) else b
        }
    }.getOrNull()

    fun decodeDataUrl(url: String): Bitmap? = runCatching {
        val i = url.indexOf("base64,")
        if (i < 0) return@runCatching null
        val bytes = Base64.decode(url.substring(i + 7), Base64.DEFAULT)
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }.getOrNull()
}

fun fmtSize(b: Long): String = when {
    b < 1024 -> "$b Б"
    b < 1024 * 1024 -> String.format(java.util.Locale.US, "%.1f КБ", b / 1024.0)
    b < 1024L * 1024 * 1024 -> String.format(java.util.Locale.US, "%.1f МБ", b / 1048576.0)
    else -> String.format(java.util.Locale.US, "%.2f ГБ", b / 1073741824.0)
}

fun fmtDuration(ms: Long): String = when {
    ms < 1000 -> "${ms} мс"
    ms < 60_000 -> String.format(java.util.Locale.US, "%.1f с", ms / 1000.0)
    else -> "${ms / 60_000} мин ${(ms / 1000) % 60} с"
}
