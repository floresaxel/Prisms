package com.prisms.nativebits

import android.annotation.SuppressLint
import android.content.Context
import android.util.Base64
import com.facebook.react.modules.network.CustomClientBuilder
import com.facebook.react.modules.network.OkHttpClientFactory
import com.facebook.react.modules.network.OkHttpClientProvider
import com.facebook.react.modules.websocket.WebSocketModule
import java.net.URL
import java.security.KeyStore
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient

/**
 * Whom this app speaks to (security audit V-09, V-10).
 *
 * The user's computer makes its own certificate, so no authority vouches for it: it is
 * known by the key in it. A server is let through when its certificate carries the key of
 * the computer this phone is paired with, or when Android trusts it anyway (a real
 * deployment). TLS has the server prove that it holds the key, so passing somebody else's
 * certificate along gets nobody anywhere.
 */
internal object ComputerTrust {
  /** Keys as base64 of DER, the way the computer writes its own (scripts/phone-tls.mjs). */
  @Volatile private var keys: Set<String> = emptySet()

  fun trust(ids: List<String>) {
    keys = ids.toSet()
  }

  private fun keyOf(certificate: X509Certificate): String = Base64.encodeToString(certificate.publicKey.encoded, Base64.NO_WRAP)

  private val system: X509TrustManager by lazy {
    TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
      .apply { init(null as KeyStore?) }
      .trustManagers.filterIsInstance<X509TrustManager>().first()
  }

  @SuppressLint("CustomX509TrustManager")
  private val manager = object : X509TrustManager {
    override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = throw CertificateException("no clients here")

    override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
      if (chain.isNotEmpty() && keyOf(chain[0]) in keys) return
      system.checkServerTrusted(chain, authType)
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = system.acceptedIssuers
  }

  /** The computer's certificate names no address: it has another one on every network. Any other has to be for the host asked for. */
  private val names = HostnameVerifier { host, session ->
    val leaf = runCatching { session.peerCertificates.firstOrNull() as? X509Certificate }.getOrNull()
    (leaf != null && keyOf(leaf) in keys) || HttpsURLConnection.getDefaultHostnameVerifier().verify(host, session)
  }

  private fun apply(builder: OkHttpClient.Builder): OkHttpClient.Builder {
    val context = SSLContext.getInstance("TLS").apply { init(null, arrayOf(manager), null) }
    return builder.sslSocketFactory(context.socketFactory, manager).hostnameVerifier(names)
  }

  /** Before React Native makes the client that `fetch` uses, and the one for WebSockets. */
  fun install(context: Context) {
    OkHttpClientProvider.setOkHttpClientFactory(OkHttpClientFactory { apply(OkHttpClientProvider.createClientBuilder(context)).build() })
    WebSocketModule.setCustomClientBuilder(CustomClientBuilder { apply(it) })
  }

  /**
   * Which key the server at [host] has, and what it says of itself. Whoever answers is
   * listened to here, so nothing goes along but the question: no cookie, no sign-in. It
   * is for the user to say whether the key is their computer's.
   */
  fun identify(host: String, port: Int, ms: Int): Map<String, String>? {
    if (port !in 1..65535) return null
    var key: String? = null
    @SuppressLint("CustomX509TrustManager")
    val look = object : X509TrustManager {
      @SuppressLint("TrustAllX509TrustManager")
      override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) = Unit

      @SuppressLint("TrustAllX509TrustManager")
      override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        key = chain.firstOrNull()?.let { keyOf(it) }
      }

      override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    var connection: HttpsURLConnection? = null
    return try {
      connection = URL("https", host, port, "/phone/hello").openConnection() as HttpsURLConnection
      connection.run {
        // a context of its own each time: a session taken up again would skip the look at the certificate
        sslSocketFactory = SSLContext.getInstance("TLS").apply { init(null, arrayOf(look), null) }.socketFactory
        hostnameVerifier = HostnameVerifier { _, _ -> true }
        connectTimeout = ms
        readTimeout = ms
        instanceFollowRedirects = false
        useCaches = false
        if (responseCode != 200) return null
        val said = ByteArray(MOST_SAID)
        var n = 0
        inputStream.use { while (n < said.size) n += it.read(said, n, said.size - n).also { read -> if (read < 0) return@use } }
        key?.let { mapOf("key" to it, "body" to String(said, 0, maxOf(n, 0))) }
      }
    } catch (_: Exception) {
      null
    } finally {
      connection?.disconnect()
    }
  }

  private const val MOST_SAID = 4096
}
