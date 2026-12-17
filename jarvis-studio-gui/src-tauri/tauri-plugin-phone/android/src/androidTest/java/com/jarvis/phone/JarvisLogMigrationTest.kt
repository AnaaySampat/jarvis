package com.jarvis.phone

import android.content.Context
import androidx.room.Room
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteOpenHelper
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith

/** The event log's v2 → v3 upgrade ("forget" tombstones) keeps the log and the decisions. */
@RunWith(AndroidJUnit4::class)
class JarvisLogMigrationTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()
    private val names = mutableListOf<String>()

    @After
    fun tearDown() {
        names.forEach(context::deleteDatabase)
    }

    @Test
    fun upgradeKeepsEntriesAndDecisionsAndAddsForgets() = runBlocking {
        val name = "jarvis-log-${System.nanoTime()}.db".also(names::add)
        createVersion2(name)
        val db = Room.databaseBuilder(context, JarvisLogDatabase::class.java, name)
            .addMigrations(JarvisLogDatabase.MIGRATION_1_2, JarvisLogDatabase.MIGRATION_2_3)
            .allowMainThreadQueries()
            .build()
        assertEquals(1, db.events().count())
        assertNotNull(db.decisions().get("d1"))
        val now = System.currentTimeMillis()
        db.events().insertForget(EventLogPolicy.forget("", "Mum", "", "", 0, false, now)!!)
        assertEquals("Mum", db.events().forgets().single().person)
        db.close()
    }

    private fun createVersion2(name: String) {
        val helper = FrameworkSQLiteOpenHelperFactory().create(
            SupportSQLiteOpenHelper.Configuration.builder(context)
                .name(name)
                .callback(object : SupportSQLiteOpenHelper.Callback(2) {
                    override fun onCreate(db: SupportSQLiteDatabase) {
                        db.execSQL(
                            """CREATE TABLE IF NOT EXISTS `life_events` (
                                `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
                                `source` TEXT NOT NULL,
                                `kind` TEXT NOT NULL,
                                `pkg` TEXT NOT NULL,
                                `app` TEXT NOT NULL,
                                `conversation` TEXT NOT NULL,
                                `sender` TEXT NOT NULL,
                                `text` TEXT NOT NULL,
                                `atMs` INTEGER NOT NULL,
                                `verified` INTEGER NOT NULL,
                                `dedupeKey` TEXT NOT NULL DEFAULT ''
                            )""",
                        )
                        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS `index_life_events_dedupeKey` ON `life_events` (`dedupeKey`)")
                        db.execSQL("CREATE INDEX IF NOT EXISTS `index_life_events_atMs` ON `life_events` (`atMs`)")
                        db.execSQL(
                            """CREATE TABLE IF NOT EXISTS `decisions` (
                                `id` TEXT NOT NULL, `kind` TEXT NOT NULL, `title` TEXT NOT NULL,
                                `body` TEXT NOT NULL, `payloadJson` TEXT NOT NULL, `state` TEXT NOT NULL,
                                `answeredBy` TEXT NOT NULL, `createdAtMs` INTEGER NOT NULL,
                                `expiresAtMs` INTEGER NOT NULL, `answeredAtMs` INTEGER NOT NULL,
                                `resultOk` INTEGER NOT NULL, `resultSummary` TEXT NOT NULL,
                                `reported` INTEGER NOT NULL, PRIMARY KEY(`id`)
                            )""",
                        )
                    }

                    override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
                })
                .build(),
        )
        val db = helper.writableDatabase
        val now = System.currentTimeMillis()
        db.execSQL(
            "INSERT INTO life_events (source, kind, pkg, app, conversation, sender, text, atMs, verified, dedupeKey) " +
                "VALUES ('notification', 'message', 'com.whatsapp', 'WhatsApp', 'Mum', 'Mum', 'hi', ?, 0, 'k1')",
            arrayOf<Any>(now),
        )
        db.execSQL(
            "INSERT INTO decisions VALUES ('d1', 'message', 'Send to Mum?', 'hi', '{}', 'open', '', ?, ?, 0, 0, '', 0)",
            arrayOf<Any>(now, now + 60_000),
        )
        helper.close()
    }
}
