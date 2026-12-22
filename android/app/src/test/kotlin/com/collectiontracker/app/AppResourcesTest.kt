package com.collectiontracker.app

import android.content.pm.ApplicationInfo
import android.graphics.drawable.AdaptiveIconDrawable
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.xmlpull.v1.XmlPullParser
import kotlin.test.*

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AppResourcesTest {
  private val application get() = RuntimeEnvironment.getApplication()

  @Test fun appDataIsExcludedFromCloudBackupsAndDeviceTransfers() {
    assertEquals(0, application.applicationInfo.flags and ApplicationInfo.FLAG_ALLOW_BACKUP)
    val rulesId = application.assets.openXmlResourceParser("AndroidManifest.xml").use { manifest ->
      while (manifest.next() != XmlPullParser.END_DOCUMENT) {
        if (manifest.eventType == XmlPullParser.START_TAG && manifest.name == "application") {
          return@use manifest.getAttributeResourceValue(
            "http://schemas.android.com/apk/res/android", "dataExtractionRules", 0
          )
        }
      }
      fail("Missing application element")
    }

    val domains = setOf(
      "root", "file", "database", "sharedpref", "external",
      "device_root", "device_file", "device_database", "device_sharedpref",
    )
    val exclusions = mutableMapOf<String, Set<String>>()
    application.resources.getXml(rulesId).use { rules ->
      rules.next()
      rules.nextTag()
      assertEquals("data-extraction-rules", rules.name)
      while (rules.nextTag() == XmlPullParser.START_TAG) {
        val mode = rules.name
        val excluded = mutableSetOf<String>()
        while (rules.nextTag() == XmlPullParser.START_TAG) {
          assertEquals("exclude", rules.name)
          assertEquals(".", rules.getAttributeValue(null, "path"))
          excluded.add(rules.getAttributeValue(null, "domain"))
          rules.nextTag()
        }
        exclusions[mode] = excluded
      }
    }
    assertEquals(mapOf("cloud-backup" to domains, "device-transfer" to domains), exclusions)
  }

  @Test fun launcherLoadsAdaptiveAndThemedIconLayers() {
    val icon = assertIs<AdaptiveIconDrawable>(application.getDrawable(application.applicationInfo.icon))
    assertNotNull(icon.background)
    assertNotNull(icon.foreground)
    assertNotNull(icon.monochrome)
  }
}
