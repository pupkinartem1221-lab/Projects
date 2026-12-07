package com.aiagent.app

import android.app.Application
import com.aiagent.app.data.Api
import com.aiagent.app.data.Connection
import com.aiagent.app.data.Locator
import com.aiagent.app.data.Prefs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

class AgentApp : Application() {
    lateinit var prefs: Prefs
    lateinit var api: Api
    lateinit var locator: Locator
    lateinit var connection: Connection
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        api = Api(prefs)
        locator = Locator(api.http)
        connection = Connection(prefs, api, locator, scope)
        connection.boot()
    }
}
