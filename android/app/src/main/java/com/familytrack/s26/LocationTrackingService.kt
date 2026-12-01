package com.familytrack.s26

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.location.Location
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.google.android.gms.location.FusedLocationProviderClient
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.time.Instant
import java.util.concurrent.TimeUnit

class LocationTrackingService : Service() {

    private lateinit var fusedClient: FusedLocationProviderClient
    private var wakeLock: PowerManager.WakeLock? = null
    private var webSocket: WebSocket? = null
    private var wsConnected = false
    private val mainHandler = Handler(Looper.getMainLooper())

    private val client = OkHttpClient.Builder()
        .pingInterval(15, TimeUnit.SECONDS)
        .connectTimeout(5, TimeUnit.SECONDS)
        .build()

    private val locationCallback = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            val loc = result.lastLocation ?: return
            pushLocation(loc)
        }
    }

    override fun onCreate() {
        super.onCreate()
        fusedClient = LocationServices.getFusedLocationProviderClient(this)
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIF_ID, buildNotification())
        acquireWakeLock()
        connectWebSocket()
        startLocationUpdates()
        return START_STICKY
    }

    override fun onDestroy() {
        super.onDestroy()
        fusedClient.removeLocationUpdates(locationCallback)
        webSocket?.close(1000, "Stopped")
        wakeLock?.let { if (it.isHeld) it.release() }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun acquireWakeLock() {
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (wakeLock == null) {
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FamilyTrack::S26WakeLock")
        }
        if (wakeLock?.isHeld == false) {
            wakeLock?.acquire(10 * 60 * 60 * 1000L)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startLocationUpdates() {
        val request = LocationRequest.Builder(Priority.PRIORITY_HIGH_ACCURACY, 1000L)
            .setMinUpdateIntervalMillis(1000L)
            .setMinUpdateDistanceMeters(0f)
            .setWaitForAccurateLocation(false)
            .build()

        fusedClient.requestLocationUpdates(request, locationCallback, Looper.getMainLooper())
    }

    private fun prefs() = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    private fun connectWebSocket() {
        val baseUrl = (prefs().getString(KEY_SERVER_URL, "https://family-track.onrender.com") ?: "").trimEnd('/')
        if (baseUrl.isEmpty()) return

        val wsUrl = baseUrl
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://") + "/ws"

        val req = Request.Builder()
            .url(wsUrl)
            .addHeader("bypass-tunnel-reminder", "true")
            .build()
        webSocket = client.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                wsConnected = true
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                wsConnected = false
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                wsConnected = false
                scheduleReconnect()
            }
        })
    }

    private fun scheduleReconnect() {
        mainHandler.removeCallbacksAndMessages("ws_reconnect")
        mainHandler.postAtTime({
            if (prefs().getBoolean(KEY_TRACKING_ACTIVE, false)) {
                connectWebSocket()
            }
        }, "ws_reconnect", android.os.SystemClock.uptimeMillis() + 3000L)
    }

    private fun readBattery(): Pair<Int, Boolean> {
        val bm = getSystemService(Context.BATTERY_SERVICE) as BatteryManager
        val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val statusIntent = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val status = statusIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
            status == BatteryManager.BATTERY_STATUS_FULL
        return Pair(pct, charging)
    }

    private fun pushLocation(loc: Location) {
        val p = prefs()
        val memberId = p.getString(KEY_MEMBER_ID, "s26") ?: "s26"
        val memberName = p.getString(KEY_MEMBER_NAME, "My S26") ?: "My S26"
        val role = if (memberId == "mom" || memberId == "dad") "parent" else "child"
        val familyCode = p.getString(KEY_FAMILY_CODE, "S26FAMILY") ?: "S26FAMILY"
        val (battery, isCharging) = readBattery()

        val payload = JSONObject().apply {
            put("type", "ping_location")
            put("familyCode", familyCode)
            put("memberId", memberId)
            put("name", memberName)
            put("role", role)
            put("deviceModel", Build.MODEL)
            put("lat", loc.latitude)
            put("lng", loc.longitude)
            put("speed", loc.speed.toDouble())
            put("bearing", loc.bearing.toDouble())
            put("accuracy", loc.accuracy.toDouble())
            put("battery", battery)
            put("isCharging", isCharging)
            put("recordedAt", Instant.now().toString())
        }

        if (wsConnected && webSocket != null) {
            webSocket?.send(payload.toString())
        } else {
            val baseUrl = (p.getString(KEY_SERVER_URL, "https://family-track.onrender.com") ?: "").trimEnd('/')
            if (baseUrl.isNotEmpty()) {
                val body = payload.toString().toRequestBody("application/json".toMediaType())
                val req = Request.Builder()
                    .url("$baseUrl/api/location")
                    .addHeader("x-family-code", familyCode)
                    .addHeader("bypass-tunnel-reminder", "true")
                    .post(body)
                    .build()
                client.newCall(req).enqueue(object : okhttp3.Callback {
                    override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {}
                    override fun onResponse(call: okhttp3.Call, response: Response) {
                        response.close()
                    }
                })
            }
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Live Location Sharing",
                NotificationManager.IMPORTANCE_LOW
            )
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("FamilyTrack Active")
            .setContentText("Sharing live location every second")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    companion object {
        const val CHANNEL_ID = "familytrack_live"
        const val NOTIF_ID = 1001
        const val PREFS_NAME = "familytrack_prefs"
        const val KEY_MEMBER_ID = "member_id"
        const val KEY_MEMBER_NAME = "member_name"
        const val KEY_SERVER_URL = "server_url"
        const val KEY_FAMILY_CODE = "family_code"
        const val KEY_TRACKING_ACTIVE = "tracking_active"
    }
}
