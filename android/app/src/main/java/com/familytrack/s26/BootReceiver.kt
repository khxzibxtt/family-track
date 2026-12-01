package com.familytrack.s26

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            val prefs = context.getSharedPreferences(
                LocationTrackingService.PREFS_NAME,
                Context.MODE_PRIVATE
            )
            if (prefs.getBoolean(LocationTrackingService.KEY_TRACKING_ACTIVE, false)) {
                ContextCompat.startForegroundService(
                    context,
                    Intent(context, LocationTrackingService::class.java)
                )
            }
        }
    }
}
