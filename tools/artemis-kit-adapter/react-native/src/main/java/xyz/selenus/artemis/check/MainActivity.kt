package xyz.selenus.artemis.check

import android.app.Application
import com.facebook.react.ReactActivity
import com.facebook.react.ReactApplication
import com.facebook.react.ReactHost
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.facebook.react.defaults.DefaultReactHost
import com.facebook.react.runtime.hermes.HermesInstance
import com.facebook.react.shell.MainReactPackage
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader

class CheckApplication : Application(), ReactApplication {
    override val reactHost: ReactHost by lazy {
        DefaultReactHost.getDefaultReactHost(
            context = this,
            packageList = listOf(MainReactPackage()),
            jsRuntimeFactory = HermesInstance(),
            useDevSupport = false,
        )
    }

    override fun onCreate() {
        super.onCreate()
        SoLoader.init(this, OpenSourceMergedSoMapping)
        DefaultNewArchitectureEntryPoint.load()
    }
}

class MainActivity : ReactActivity() {
    override fun getMainComponentName() = "ArtemisCheck"
    override fun createReactActivityDelegate() = DefaultReactActivityDelegate(this, mainComponentName, true)
}
