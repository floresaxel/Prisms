package com.prisms.nativebits

import android.app.Application
import android.content.Context
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

/**
 * Runs with the app's own start, before any JavaScript.
 *
 * Expo's autolinking finds this by the FILE's name: anything but `…Package.kt` is passed
 * over without a word, and the app would then trust no computer at all.
 */
class PrismsNativePackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(
      object : ApplicationLifecycleListener {
        override fun onCreate(application: Application) = ComputerTrust.install(application)
      }
    )
}
