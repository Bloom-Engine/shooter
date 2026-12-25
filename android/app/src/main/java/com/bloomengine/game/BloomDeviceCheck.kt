// The screen shown on a device Bloom cannot run on, instead of starting the game. Copied from
// the engine's reference (docs/android/BloomDeviceCheck.kt in Bloom-Engine/engine). The contract
// is in the engine's docs/android-known-issues.md, section 5.
//
// An engine without the check (before Bloom-Engine/engine#434) has no
// nativeDeviceUnsupported: the call then throws UnsatisfiedLinkError, and the game starts as it
// always did.
package com.bloomengine.game

import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

object BloomDeviceCheck {
    /**
     * True when the game may start. Otherwise the Activity shows why it cannot, and the caller
     * returns without starting the game. The check takes a few tens of milliseconds (a Vulkan
     * instance is created and dropped) and is done once per process.
     */
    fun mayStart(activity: Activity): Boolean {
        val found = try {
            BloomGameBridge.nativeDeviceUnsupported(
                activity.filesDir.absolutePath,
                versionCode(activity),
            )
        } catch (e: UnsatisfiedLinkError) {
            null // an engine without the check: start as before
        } ?: return true
        show(activity, found)
        return false
    }

    /** The app's version code: a new version checks again after a refusal for crashing. */
    private fun versionCode(activity: Activity): String = try {
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        if (Build.VERSION.SDK_INT >= 28) {
            info.longVersionCode.toString()
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toString()
        }
    } catch (e: Exception) {
        "unknown"
    }

    private fun show(activity: Activity, found: String) {
        val app = activity.applicationInfo.loadLabel(activity.packageManager).toString()
        val pad = (24 * activity.resources.displayMetrics.density).toInt()
        val column = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(Color.BLACK)
        }
        fun line(text: String, size: Float, color: Int) = TextView(activity).apply {
            this.text = text
            textSize = size
            setTextColor(color)
            gravity = Gravity.CENTER
            setPadding(0, pad / 2, 0, pad / 2)
        }
        column.addView(line("$app can't run on this device", 22f, Color.WHITE))
        column.addView(
            line(
                "It needs a phone or tablet with Vulkan 1.1 graphics. This device has: $found.",
                16f,
                Color.LTGRAY,
            )
        )
        column.addView(line("The details are in the system log, tag BloomEngine.", 12f, Color.GRAY))
        column.addView(Button(activity).apply {
            text = "Close"
            setOnClickListener { activity.finishAndRemoveTask() }
        })
        activity.setContentView(column)
    }
}
