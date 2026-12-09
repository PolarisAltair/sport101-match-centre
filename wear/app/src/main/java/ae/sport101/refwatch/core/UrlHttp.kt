package ae.sport101.refwatch.core

import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

/**
 * Talks to the Match Centre. The watch reaches it over its own Wi-Fi or LTE,
 * or through the paired phone's connection (Wear OS does that automatically).
 */
class UrlHttp(private val baseUrl: () -> String = { DEFAULT_BASE_URL }) : Http {
  constructor(fixed: String) : this({ fixed })
  companion object {
    const val DEFAULT_BASE_URL = "https://app.sport101.ae/"
    /** The Mac running `npm start`, as seen from the Android emulator. For testing only. */
    const val EMULATOR_HOST_URL = "http://10.0.2.2:3000/"
  }

  override suspend fun send(method: String, path: String, body: String?, token: String?): String = withContext(Dispatchers.IO) {
    val c = URL(baseUrl().trimEnd('/') + "/" + path).openConnection() as HttpURLConnection
    try {
      c.requestMethod = method
      c.connectTimeout = 15_000
      c.readTimeout = 15_000
      c.setRequestProperty("Accept", "application/json")
      if (token != null) c.setRequestProperty("Authorization", "Bearer $token")
      if (body != null) {
        c.doOutput = true
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      }
      val status = c.responseCode
      val text = (if (status in 200..299) c.inputStream else c.errorStream)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
      if (status !in 200..299) {
        val code = runCatching { (Json.parseToJsonElement(text) as JsonObject).str("error") }.getOrNull() ?: "http_$status"
        throw ApiError(status, code)
      }
      text
    } finally {
      c.disconnect()
    }
  }
}
