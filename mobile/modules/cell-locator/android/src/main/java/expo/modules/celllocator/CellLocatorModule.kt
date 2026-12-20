package expo.modules.celllocator

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.telephony.CellIdentityGsm
import android.telephony.CellIdentityLte
import android.telephony.CellIdentityNr
import android.telephony.CellIdentityWcdma
import android.telephony.CellInfo
import android.telephony.CellInfoGsm
import android.telephony.CellInfoLte
import android.telephony.CellInfoNr
import android.telephony.CellInfoWcdma
import android.telephony.CellSignalStrengthNr
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class CellLocatorModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CellLocator")

    AsyncFunction("isSupported") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      val hasTelephonyFeature =
        context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
      val tm = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
      hasTelephonyFeature && tm != null
    }

    AsyncFunction("getPermissionStatus") {
      val context = appContext.reactContext
      if (context == null) {
        return@AsyncFunction mapOf(
          "fineLocation" to "denied",
          "locationServicesEnabled" to false
        )
      }
      val fineGranted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.ACCESS_FINE_LOCATION
      ) == PackageManager.PERMISSION_GRANTED
      val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      val locationEnabled = lm != null && LocationManagerCompat.isLocationEnabled(lm)
      mapOf(
        "fineLocation" to if (fineGranted) "granted" else "denied",
        "locationServicesEnabled" to locationEnabled
      )
    }

    AsyncFunction("getCellSnapshotAsync") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("E_NO_CONTEXT", "React context is unavailable.", null)
        return@AsyncFunction
      }

      val fineGranted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.ACCESS_FINE_LOCATION
      ) == PackageManager.PERMISSION_GRANTED
      if (!fineGranted) {
        promise.reject(
          "E_PERMISSION_DENIED",
          "ACCESS_FINE_LOCATION permission is required to read cellular tower info.",
          null
        )
        return@AsyncFunction
      }

      val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      val locationEnabled = lm != null && LocationManagerCompat.isLocationEnabled(lm)
      if (!locationEnabled) {
        promise.reject(
          "E_LOCATION_DISABLED",
          "Device Location Services must be enabled to scan cell towers.",
          null
        )
        return@AsyncFunction
      }

      val telephony = context.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
      if (telephony == null) {
        promise.reject("E_NO_TELEPHONY", "TelephonyManager is unavailable on this device.", null)
        return@AsyncFunction
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        requestModernCellInfo(telephony, promise)
      } else {
        resolveFromAllCellInfo(telephony, promise, "getAllCellInfo")
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun requestModernCellInfo(telephony: TelephonyManager, promise: Promise) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
      resolveFromAllCellInfo(telephony, promise, "getAllCellInfo")
      return
    }

    val settled = AtomicBoolean(false)
    val executor = Executors.newSingleThreadExecutor()
    val mainHandler = Handler(Looper.getMainLooper())

    val timeoutRunnable = Runnable {
      if (settled.compareAndSet(false, true)) {
        try {
          resolveFromAllCellInfo(telephony, promise, "getAllCellInfo")
        } finally {
          executor.shutdown()
        }
      }
    }
    mainHandler.postDelayed(timeoutRunnable, 5000L)

    try {
      telephony.requestCellInfoUpdate(
        executor,
        object : TelephonyManager.CellInfoCallback() {
          override fun onCellInfo(cellInfo: MutableList<CellInfo>) {
            if (!settled.compareAndSet(false, true)) return
            mainHandler.removeCallbacks(timeoutRunnable)
            try {
              if (cellInfo.isNotEmpty()) {
                promise.resolve(buildSnapshotPayload(telephony, cellInfo, "requestCellInfoUpdate"))
              } else {
                val cached = safeGetAllCellInfo(telephony)
                val source = if (cached.isNotEmpty()) "getAllCellInfo" else "requestCellInfoUpdate"
                promise.resolve(buildSnapshotPayload(telephony, cached, source))
              }
            } catch (err: Throwable) {
              promise.reject("E_CELL_SCAN_FAILED", err.message ?: "Failed to parse cell info.", err)
            } finally {
              executor.shutdown()
            }
          }

          override fun onError(errorCode: Int, detail: Throwable?) {
            if (!settled.compareAndSet(false, true)) return
            mainHandler.removeCallbacks(timeoutRunnable)
            try {
              resolveFromAllCellInfo(telephony, promise, "getAllCellInfo")
            } finally {
              executor.shutdown()
            }
          }
        }
      )
    } catch (err: SecurityException) {
      if (settled.compareAndSet(false, true)) {
        mainHandler.removeCallbacks(timeoutRunnable)
        executor.shutdown()
        promise.reject("E_PERMISSION_DENIED", err.message ?: "Location permission denied.", err)
      }
    } catch (_: Throwable) {
      if (settled.compareAndSet(false, true)) {
        mainHandler.removeCallbacks(timeoutRunnable)
        try {
          resolveFromAllCellInfo(telephony, promise, "getAllCellInfo")
        } finally {
          executor.shutdown()
        }
      }
    }
  }

  @SuppressLint("MissingPermission")
  private fun safeGetAllCellInfo(telephony: TelephonyManager): List<CellInfo> {
    return try {
      telephony.allCellInfo ?: emptyList()
    } catch (_: SecurityException) {
      emptyList()
    } catch (_: Throwable) {
      emptyList()
    }
  }

  private fun resolveFromAllCellInfo(
    telephony: TelephonyManager,
    promise: Promise,
    source: String
  ) {
    try {
      val list = safeGetAllCellInfo(telephony)
      promise.resolve(buildSnapshotPayload(telephony, list, source))
    } catch (err: Throwable) {
      promise.reject("E_CELL_SCAN_FAILED", err.message ?: "Failed to read cell info.", err)
    }
  }

  private fun buildSnapshotPayload(
    telephony: TelephonyManager,
    rawCells: List<CellInfo>,
    source: String
  ): Map<String, Any?> {
    val cells = rawCells
      .mapNotNull { parseCellInfo(it) }
      .sortedWith(
        compareByDescending<Map<String, Any?>> { it["isRegistered"] as? Boolean ?: false }
          .thenByDescending { (it["dbm"] as? Int) ?: Int.MIN_VALUE }
      )

    val operatorName = try {
      telephony.networkOperatorName?.trim()?.takeIf { it.isNotEmpty() }
    } catch (_: Throwable) {
      null
    }

    return mapOf(
      "timestamp" to isoNowUtc(),
      "source" to source,
      "simState" to mapSimState(telephony.simState),
      "networkOperatorName" to operatorName,
      "cells" to cells
    )
  }

  private fun parseCellInfo(info: CellInfo): Map<String, Any?>? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && info is CellInfoNr) {
      val id = info.cellIdentity as? CellIdentityNr ?: return null
      val sig = info.cellSignalStrength as? CellSignalStrengthNr
      val rsrp = sanitizeSignal(sig?.ssRsrp) ?: sanitizeSignal(sig?.csiRsrp)
      val dbm = sanitizeSignal(sig?.dbm) ?: rsrp
      return mapOf(
        "radioType" to "NR",
        "isRegistered" to info.isRegistered,
        "mcc" to id.mccString?.takeIf { it.isNotBlank() },
        "mnc" to id.mncString?.takeIf { it.isNotBlank() },
        "tacOrLac" to sanitizePositiveInt(id.tac),
        "cellId" to sanitizePositiveLong(id.nci),
        "rsrp" to rsrp,
        "dbm" to dbm,
        "level" to sanitizeLevel(sig?.level)
      )
    }

    if (info is CellInfoLte) {
      val id: CellIdentityLte = info.cellIdentity
      val sig = info.cellSignalStrength
      val mcc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        id.mccString?.takeIf { it.isNotBlank() }
      } else {
        @Suppress("DEPRECATION")
        sanitizePositiveInt(id.mcc)?.toString()
      }
      val mnc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        id.mncString?.takeIf { it.isNotBlank() }
      } else {
        @Suppress("DEPRECATION")
        sanitizePositiveInt(id.mnc)?.toString()
      }
      val rsrp = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        sanitizeSignal(sig.rsrp)
      } else {
        null
      }
      return mapOf(
        "radioType" to "LTE",
        "isRegistered" to info.isRegistered,
        "mcc" to mcc,
        "mnc" to mnc,
        "tacOrLac" to sanitizePositiveInt(id.tac),
        "cellId" to sanitizePositiveInt(id.ci)?.toLong(),
        "rsrp" to rsrp,
        "dbm" to sanitizeSignal(sig.dbm),
        "level" to sanitizeLevel(sig.level)
      )
    }

    if (info is CellInfoWcdma) {
      val id: CellIdentityWcdma = info.cellIdentity
      val sig = info.cellSignalStrength
      val mcc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        id.mccString?.takeIf { it.isNotBlank() }
      } else {
        @Suppress("DEPRECATION")
        sanitizePositiveInt(id.mcc)?.toString()
      }
      val mnc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        id.mncString?.takeIf { it.isNotBlank() }
      } else {
        @Suppress("DEPRECATION")
        sanitizePositiveInt(id.mnc)?.toString()
      }
      return mapOf(
        "radioType" to "WCDMA",
        "isRegistered" to info.isRegistered,
        "mcc" to mcc,
        "mnc" to mnc,
        "tacOrLac" to sanitizePositiveInt(id.lac),
        "cellId" to sanitizePositiveInt(id.cid)?.toLong(),
        "rsrp" to null,
        "dbm" to sanitizeSignal(sig.dbm),
        "level" to sanitizeLevel(sig.level)
      )
    }

    if (info is CellInfoGsm) {
      val id: CellIdentityGsm = info.cellIdentity
      val sig = info.cellSignalStrength
      val mcc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        id.mccString?.takeIf { it.isNotBlank() }
      } else {
        @Suppress("DEPRECATION")
        sanitizePositiveInt(id.mcc)?.toString()
      }
      val mnc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        id.mncString?.takeIf { it.isNotBlank() }
      } else {
        @Suppress("DEPRECATION")
        sanitizePositiveInt(id.mnc)?.toString()
      }
      return mapOf(
        "radioType" to "GSM",
        "isRegistered" to info.isRegistered,
        "mcc" to mcc,
        "mnc" to mnc,
        "tacOrLac" to sanitizePositiveInt(id.lac),
        "cellId" to sanitizePositiveInt(id.cid)?.toLong(),
        "rsrp" to null,
        "dbm" to sanitizeSignal(sig.dbm),
        "level" to sanitizeLevel(sig.level)
      )
    }

    return null
  }

  private fun sanitizePositiveInt(value: Int?): Int? {
    if (value == null || value <= 0 || value == Int.MAX_VALUE || value == CellInfo.UNAVAILABLE) {
      return null
    }
    return value
  }

  private fun sanitizePositiveLong(value: Long?): Long? {
    if (value == null || value <= 0L || value == Long.MAX_VALUE) {
      return null
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && value == CellInfo.UNAVAILABLE_LONG) {
      return null
    }
    return value
  }

  private fun sanitizeSignal(value: Int?): Int? {
    if (value == null || value == Int.MAX_VALUE || value == Int.MIN_VALUE || value == CellInfo.UNAVAILABLE || value > 0) {
      return null
    }
    return value
  }

  private fun sanitizeLevel(level: Int?): Int? {
    if (level == null || level < 0 || level > 5) return null
    return level
  }

  private fun mapSimState(state: Int): String {
    return when (state) {
      TelephonyManager.SIM_STATE_READY -> "ready"
      TelephonyManager.SIM_STATE_ABSENT -> "absent"
      TelephonyManager.SIM_STATE_PIN_REQUIRED -> "pin_required"
      TelephonyManager.SIM_STATE_PUK_REQUIRED -> "puk_required"
      TelephonyManager.SIM_STATE_NETWORK_LOCKED -> "network_locked"
      TelephonyManager.SIM_STATE_NOT_READY -> "not_ready"
      TelephonyManager.SIM_STATE_PERM_DISABLED -> "perm_disabled"
      TelephonyManager.SIM_STATE_CARD_IO_ERROR -> "card_io_error"
      TelephonyManager.SIM_STATE_CARD_RESTRICTED -> "card_restricted"
      else -> "unknown"
    }
  }

  private fun isoNowUtc(): String {
    val sdf = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    sdf.timeZone = TimeZone.getTimeZone("UTC")
    return sdf.format(Date())
  }
}
