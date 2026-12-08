require "json"

package = JSON.parse(File.read(File.join(__dir__, "../package.json")))

Pod::Spec.new do |s|
  s.name         = "ArtemisSolanaSDK"
  s.version      = package.fetch("version")
  s.summary      = "Artemis Solana SDK for React Native (iOS utility layer)"
  s.description  = <<-DESC
    iOS side of the Artemis React Native bindings. Provides cross-
    platform Base58, Base58Check, SHA-256, and Ed25519 primitives.
    Mobile Wallet Adapter 2.0 and Seed Vault are Android-only features
    defined by Solana Mobile and are not shipped on this pod; pair
    with WalletConnect on iOS if you need wallet connectivity.
  DESC
  s.homepage     = "https://github.com/QuarksBlueFoot/Selenus-Artemis-Solana-SDK-"
  s.license      = { :type => "Apache-2.0", :file => "../LICENSE" }
  s.author       = { "Bluefoot Labs" => "contact@bluefootlabs.com" }
  s.platforms    = { :ios => "13.0" }
  s.source       = { :git => "https://github.com/QuarksBlueFoot/Selenus-Artemis-Solana-SDK-.git", :tag => "v#{s.version}" }
  s.source_files = "*.{h,m,swift}"
  s.swift_version = "5.0"
  
  s.dependency "React-Core"
  
  # Note: MWA (Mobile Wallet Adapter) is Android-only as it relies on Solana Mobile Stack.
  # iOS apps should use WalletConnect or other iOS-compatible wallet connection protocols.
  # This module provides cross-platform Base58 and crypto utilities.
end
