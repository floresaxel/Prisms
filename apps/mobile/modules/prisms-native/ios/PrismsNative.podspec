Pod::Spec.new do |s|
  s.name             = 'PrismsNative'
  s.version          = '1.0.0'
  s.summary          = 'The few things Prisms needs from iOS that no library it already carries offers.'
  s.license          = { :type => 'Proprietary' }
  s.author           = 'Prisms'
  s.homepage         = 'https://github.com/floresaxel/Prisms'
  s.platforms        = { :ios => '15.1' }
  s.swift_version    = '5.4'
  s.source           = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks       = 'CryptoKit', 'Network', 'UIKit'
  # not there before iOS 16.1: without "weak" the app would not even start on an older iPhone
  s.weak_frameworks  = 'ActivityKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
  s.source_files = '**/*.swift'
end
