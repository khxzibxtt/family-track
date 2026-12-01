package com.familytrack.s26

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.View
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var etServerUrl: EditText
    private lateinit var etFamilyCode: EditText
    private lateinit var btnToggle: Button
    private lateinit var btnSettings: Button
    private lateinit var btnSaveSetup: Button
    private lateinit var btnBatteryOpt: Button
    private lateinit var panelSetup: LinearLayout
    private lateinit var tvStatus: TextView
    private lateinit var webView: WebView

    private val defaultUrl = "https://family-track.onrender.com"

    private val permLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val fine = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (fine) {
            startTracking()
            requestBackgroundLocationIfNeeded()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        etServerUrl = findViewById(R.id.etServerUrl)
        etFamilyCode = findViewById(R.id.etFamilyCode)
        btnToggle = findViewById(R.id.btnToggleTracking)
        btnSettings = findViewById(R.id.btnSettings)
        btnSaveSetup = findViewById(R.id.btnSaveSetup)
        btnBatteryOpt = findViewById(R.id.btnBatteryOpt)
        panelSetup = findViewById(R.id.panelSetup)
        tvStatus = findViewById(R.id.tvStatus)
        webView = findViewById(R.id.webView)

        val prefs = getSharedPreferences(LocationTrackingService.PREFS_NAME, Context.MODE_PRIVATE)
        val rawSavedUrl = prefs.getString(LocationTrackingService.KEY_SERVER_URL, defaultUrl) ?: defaultUrl
        val savedUrl = if (
            rawSavedUrl.contains("loca.lt") ||
            rawSavedUrl.contains("lhr.life") ||
            rawSavedUrl.contains("serveo") ||
            rawSavedUrl.contains("127.0.0.1")
        ) {
            prefs.edit().putString(LocationTrackingService.KEY_SERVER_URL, defaultUrl).apply()
            defaultUrl
        } else {
            rawSavedUrl
        }
        val savedCode = prefs.getString(LocationTrackingService.KEY_FAMILY_CODE, "S26FAMILY") ?: "S26FAMILY"

        etServerUrl.setText(savedUrl)
        etFamilyCode.setText(savedCode)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        }
        webView.webViewClient = WebViewClient()
        loadMapView(savedUrl)

        updateUiState(prefs.getBoolean(LocationTrackingService.KEY_TRACKING_ACTIVE, false))

        btnSettings.setOnClickListener {
            panelSetup.visibility = if (panelSetup.visibility == View.VISIBLE) View.GONE else View.VISIBLE
        }

        btnSaveSetup.setOnClickListener {
            saveSettings()
            panelSetup.visibility = View.GONE
            loadMapView(etServerUrl.text.toString().trim())
        }

        btnToggle.setOnClickListener {
            val active = prefs.getBoolean(LocationTrackingService.KEY_TRACKING_ACTIVE, false)
            if (active) {
                stopTracking()
            } else {
                saveSettings()
                ensurePermissionsAndStart()
            }
        }

        btnBatteryOpt.setOnClickListener {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isIgnoringBatteryOptimizations(packageName)) {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:$packageName")
                }
                startActivity(intent)
            } else {
                openAppLocationSettings()
            }
        }
    }

    private fun loadMapView(baseUrl: String) {
        val clean = baseUrl.trimEnd('/')
        if (clean.isNotEmpty()) {
            webView.loadUrl("$clean/?view=me")
        }
    }

    private fun saveSettings() {
        getSharedPreferences(LocationTrackingService.PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putString(LocationTrackingService.KEY_MEMBER_ID, "s26")
            .putString(LocationTrackingService.KEY_MEMBER_NAME, "My S26")
            .putString(LocationTrackingService.KEY_SERVER_URL, etServerUrl.text.toString().trim())
            .putString(LocationTrackingService.KEY_FAMILY_CODE, etFamilyCode.text.toString().trim())
            .apply()
    }

    private fun ensurePermissionsAndStart() {
        val needed = mutableListOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        val missing = needed.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            startTracking()
            requestBackgroundLocationIfNeeded()
        } else {
            permLauncher.launch(missing.toTypedArray())
        }
    }

    private fun requestBackgroundLocationIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val bg = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            if (bg != PackageManager.PERMISSION_GRANTED) {
                android.widget.Toast.makeText(
                    this,
                    "Please set Location permission to 'Allow all the time'",
                    android.widget.Toast.LENGTH_LONG
                ).show()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    permLauncher.launch(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION))
                } else {
                    openAppLocationSettings()
                }
            }
        }
    }

    private fun openAppLocationSettings() {
        val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
            data = Uri.parse("package:$packageName")
        }
        startActivity(intent)
    }

    private fun startTracking() {
        getSharedPreferences(LocationTrackingService.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putBoolean(LocationTrackingService.KEY_TRACKING_ACTIVE, true).apply()
        ContextCompat.startForegroundService(this, Intent(this, LocationTrackingService::class.java))
        updateUiState(true)
    }

    private fun stopTracking() {
        getSharedPreferences(LocationTrackingService.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putBoolean(LocationTrackingService.KEY_TRACKING_ACTIVE, false).apply()
        stopService(Intent(this, LocationTrackingService::class.java))
        updateUiState(false)
    }

    private fun updateUiState(active: Boolean) {
        if (active) {
            btnToggle.text = "Stop 1s"
            tvStatus.text = "Live 1-second sharing active"
        } else {
            btnToggle.text = "Start 1s"
            tvStatus.text = "1s tracking paused"
        }
    }
}
