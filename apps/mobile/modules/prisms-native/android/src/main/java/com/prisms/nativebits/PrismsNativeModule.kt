package com.prisms.nativebits

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.InterfaceAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.nio.channels.SelectionKey
import java.nio.channels.Selector
import java.nio.channels.SocketChannel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/** What the live (running timer / break) notification says. */
class LiveOptions : Record {
  @Field val title: String = ""
  @Field val text: String = ""

  /** Epoch ms the clock counts up from, or down to when [countdown]. */
  @Field val at: Double = 0.0
  @Field val countdown: Boolean = false

  /** Opened by tapping the notification. */
  @Field val url: String = "prisms://today"
  @Field val actionLabel: String? = null
  @Field val actionUrl: String? = null
}

/** One entry of the launcher icon's long-press menu. */
class ShortcutSpec : Record {
  @Field val id: String = ""
  @Field val label: String = ""
  @Field val url: String = ""

  /** `add`, `note` or `door`: a drawable of this module. */
  @Field val icon: String = "door"
}

/**
 * The few things the app needs from Android that no library it already carries
 * offers: a notification with a clock the system ticks (so a running timer keeps
 * counting with the app closed), text shared from other apps, the launcher
 * icon's shortcuts, and finding the user's computer on the local network again
 * (session/server.ts says how these five work together).
 */
class PrismsNativeModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("PrismsNative")

    Events("onShare")

    Function("showLive") { options: LiveOptions -> showLive(options) }

    Function("hideLive") {
      NotificationManagerCompat.from(context).cancel(LIVE_ID)
    }

    /** Text another app shared into this one at launch; read once. */
    Function("takeSharedText") {
      val intent = appContext.currentActivity?.intent
      // reopened from Recents: Android replays the old share, which was handled then
      val replayed = ((intent?.flags ?: 0) and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
      val text = if (replayed) null else sharedText(intent)
      if (text != null) {
        intent?.action = Intent.ACTION_MAIN
        intent?.removeExtra(Intent.EXTRA_TEXT)
        intent?.removeExtra(Intent.EXTRA_SUBJECT)
      }
      text
    }

    /** Signed out: what was shared and never taken goes too. */
    Function("forgetShared") {
      appContext.currentActivity?.intent?.let { if (sharedText(it) != null) it.removeExtra(Intent.EXTRA_TEXT).also { _ -> appContext.currentActivity?.intent?.removeExtra(Intent.EXTRA_SUBJECT) } }
    }

    OnNewIntent { intent ->
      sharedText(intent)?.let { sendEvent("onShare", Bundle().apply { putString("text", it) }) }
    }

    Function("setShortcuts") { items: List<ShortcutSpec> -> setShortcuts(items) }

    /** The local networks this phone is on: its own address there and their size, "192.168.1.24/24". */
    Function("lanAddresses") { lanNetworks().map { "${it.address.hostAddress}/${it.networkPrefixLength}" } }

    /** Shout [call] on them; resolves with who answered, "192.168.1.20:8787", after [ms] at most. */
    AsyncFunction("discover") Coroutine { port: Int, call: String, ms: Int -> withContext(Dispatchers.IO) { discover(port, call, ms) } }

    /** Which of [hosts] take a connection on [port], after [ms] at most. */
    AsyncFunction("knock") Coroutine { hosts: List<String>, port: Int, ms: Int -> withContext(Dispatchers.IO) { knock(hosts, port, ms) } }

    /** Trust servers whose certificate carries one of [keys] (ComputerTrust.kt). */
    Function("trustComputer") { keys: List<String> -> ComputerTrust.trust(keys) }

    /** Which key the server at [host] has, and what it says of itself, within [ms]. */
    AsyncFunction("identify") Coroutine { host: String, port: Int, ms: Int -> withContext(Dispatchers.IO) { ComputerTrust.identify(host, port, ms) } }

    /** Give the server at [to] the cookies of the one at [from]: the same one, at a new address. */
    Function("copyCookies") { from: String, to: String -> copyCookies(from, to) }
  }

  private fun link(url: String, code: Int): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context,
      code,
      intent,
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
  }

  private fun mayNotify(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

  @SuppressLint("MissingPermission")
  private fun showLive(o: LiveOptions): Boolean {
    if (!mayNotify()) return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel = NotificationChannel(LIVE_CHANNEL, "Running timer", NotificationManager.IMPORTANCE_LOW).apply {
        description = "The clock of the task or habit you are timing"
        setShowBadge(false)
      }
      context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
    }
    val icon = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    fun clock(title: String, text: String?) = NotificationCompat.Builder(context, LIVE_CHANNEL)
      .setSmallIcon(if (icon != 0) icon else context.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText(text)
      .setColor(BRAND_BLUE)
      .setWhen(o.at.toLong())
      .setShowWhen(true)
      .setUsesChronometer(true)
      .setChronometerCountDown(o.countdown)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
    val builder = clock(o.title, o.text)
      // V-28: on a locked screen, for a phone set to hide private things there: the clock, and not what it is for
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(clock(if (o.countdown) "On a break" else "Timer running", null).setVisibility(NotificationCompat.VISIBILITY_PUBLIC).build())
      .setContentIntent(link(o.url, 1))
      // Android 16+: ask for the status-bar chip (ignored everywhere else)
      .addExtras(Bundle().apply { putBoolean("android.requestPromotedOngoing", true) })
    val label = o.actionLabel
    val url = o.actionUrl
    if (label != null && url != null) builder.addAction(0, label, link(url, 2))
    NotificationManagerCompat.from(context).notify(LIVE_ID, builder.build())
    return true
  }

  private fun sharedText(intent: Intent?): String? {
    if (intent?.action != Intent.ACTION_SEND || intent.type?.startsWith("text/") != true) return null
    val text = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
    val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
    val both = when {
      text.isEmpty() -> subject
      subject.isEmpty() || text.contains(subject) -> text
      else -> "$subject\n$text"
    }
    // V-27: another app writes this. As much as an iPhone's share sheet hands over
    return both.take(MOST_SHARED).ifEmpty { null }
  }

  private fun setShortcuts(items: List<ShortcutSpec>): Boolean {
    val list = items.map { item ->
      val drawable = when (item.icon) {
        "add" -> R.drawable.prisms_shortcut_add
        "note" -> R.drawable.prisms_shortcut_note
        else -> R.drawable.prisms_shortcut_door
      }
      ShortcutInfoCompat.Builder(context, item.id)
        .setShortLabel(item.label)
        .setIcon(IconCompat.createWithResource(context, drawable))
        .setIntent(
          Intent(Intent.ACTION_VIEW, Uri.parse(item.url))
            .setPackage(context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        )
        .build()
    }
    return ShortcutManagerCompat.setDynamicShortcuts(context, list)
  }

  /** Wi-Fi first, then the phone's own hotspot, cable and Bluetooth sharing. Never the mobile network: only strangers there. */
  private fun lanNetworks(): List<InterfaceAddress> = try {
    NetworkInterface.getNetworkInterfaces().asSequence()
      .filter { it.isUp && !it.isLoopback && LOCAL.containsMatchIn(it.name) }
      .sortedBy { if (it.name.startsWith("wlan")) 0 else 1 }
      .flatMap { it.interfaceAddresses.asSequence() }
      .filter { (it.address as? Inet4Address)?.isSiteLocalAddress == true }
      .toList()
  } catch (_: Exception) {
    emptyList()
  }

  private fun discover(port: Int, call: String, ms: Int): List<String> {
    val found = LinkedHashSet<String>()
    try {
      DatagramSocket().use { socket ->
        socket.broadcast = true
        val shout = call.toByteArray()
        val everyone = lanNetworks().mapNotNull { it.broadcast }.distinct()
        fun send() = everyone.forEach { to: InetAddress ->
          runCatching { socket.send(DatagramPacket(shout, shout.size, to, port)) }
        }
        val packet = DatagramPacket(ByteArray(512), 512)
        var until = SystemClock.elapsedRealtime() + ms
        // Wi-Fi drops the odd broadcast: say it again when nobody has answered
        for (round in 1..3) {
          if (found.isNotEmpty()) break
          send()
          val roundEnd = if (round == 3) until else SystemClock.elapsedRealtime() + ms / 3
          while (true) {
            val left = minOf(until, if (found.isEmpty()) roundEnd else until) - SystemClock.elapsedRealtime()
            if (left <= 0) break
            socket.soTimeout = left.toInt()
            try {
              socket.receive(packet)
            } catch (_: SocketTimeoutException) {
              break
            }
            val answer = runCatching { JSONObject(String(packet.data, 0, packet.length)) }.getOrNull()
            if (answer?.optString("app") == "prisms") {
              val at = answer.optInt("port", port)
              if (at in 1..65535) {
                found.add("${packet.address.hostAddress}:$at")
                // someone is there: give another computer a moment, not the whole wait
                until = minOf(until, SystemClock.elapsedRealtime() + 150)
              }
            }
            packet.length = packet.data.size
          }
        }
      }
    } catch (_: Exception) {
      /* no network, or none that may be called out on: the caller has another way */
    }
    return found.toList()
  }

  /**
   * One thread asks all of them at once and Android repeats the question by itself,
   * so a phone that is busy (starting this app, say) misses nobody. Whoever opens
   * first ends the wait: the caller sees who that is, and can go on with the rest.
   */
  private fun knock(hosts: List<String>, port: Int, ms: Int): List<String> {
    val open = ArrayList<String>()
    val channels = ArrayList<SocketChannel>(hosts.size)
    try {
      Selector.open().use { selector ->
        val queue = ArrayDeque(hosts)
        var waiting = 0
        var until = SystemClock.elapsedRealtime() + ms
        while (true) {
          // a few at a time: a router may drop a burst of questions about who is who
          for (i in 0 until minOf(KNOCKS_AT_ONCE, queue.size)) {
            val host = queue.removeFirst()
            try {
              val channel = SocketChannel.open().also { channels.add(it) }
              channel.configureBlocking(false)
              if (channel.connect(InetSocketAddress(InetAddress.getByName(host), port))) {
                open.add(host)
              } else {
                channel.register(selector, SelectionKey.OP_CONNECT, host)
                waiting++
              }
            } catch (_: Exception) {
              /* no way there */
            }
          }
          if (open.isNotEmpty()) {
            queue.clear()
            until = minOf(until, SystemClock.elapsedRealtime() + 100)
          }
          val left = until - SystemClock.elapsedRealtime()
          if (left <= 0 || (queue.isEmpty() && waiting == 0)) break
          selector.select(if (queue.isEmpty()) left else minOf(left, KNOCK_PAUSE_MS))
          val ready = selector.selectedKeys().iterator()
          while (ready.hasNext()) {
            val key = ready.next()
            ready.remove()
            waiting--
            val answered = try {
              (key.channel() as SocketChannel).finishConnect()
            } catch (_: Exception) {
              false
            }
            key.cancel()
            if (answered) open.add(key.attachment() as String)
          }
        }
      }
    } catch (_: Exception) {
      /* no network: nobody is there */
    } finally {
      for (channel in channels) runCatching { channel.close() }
    }
    return open
  }

  /**
   * The same computer at a new address: it gets the sign-in, and the old address, which may
   * be somebody else's by tomorrow, keeps none (V-09). Android hands out names and values
   * only, so what else the server said about them is said again here.
   */
  private fun copyCookies(from: String, to: String): Boolean {
    val (old, new) = Uri.parse(from) to Uri.parse(to)
    if (new.scheme != "https") return false
    // cookies don't tell ports apart: on the same host it has them already
    if (old.host == new.host) return true
    val jar = CookieManager.getInstance()
    val cookies = jar.getCookie(from)?.split(";")?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
    for (cookie in cookies) {
      jar.setCookie(to, "$cookie; Path=/; Max-Age=$KEEP_SECONDS; Secure; HttpOnly; SameSite=Lax")
      jar.setCookie(from, "${cookie.substringBefore('=')}=; Path=/; Max-Age=0; Secure; HttpOnly")
    }
    jar.flush()
    return cookies.isNotEmpty()
  }

  private companion object {
    val LOCAL = Regex("^(wlan|swlan|ap|softap|wifi|eth|rndis|ncm|usb|bt-pan|br)")
    const val KNOCKS_AT_ONCE = 32
    const val KNOCK_PAUSE_MS = 20L
    const val LIVE_CHANNEL = "live"
    const val LIVE_ID = 4108
    const val BRAND_BLUE = 0xFF2459E6.toInt()
    const val MOST_SHARED = 8_000

    /** Two days: the server gives a new cookie, with its own date, once the old one is a day old. */
    const val KEEP_SECONDS = 172_800
  }
}
