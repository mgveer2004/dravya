Pod::Spec.new do |s|
  s.name           = 'DravyaBackupExclusion'
  s.version        = '1.0.0'
  s.summary        = 'Marks on-device paths with NSURLIsExcludedFromBackupKey (iCloud / Finder backups).'
  s.description    = 'Keeps the SQLCipher database directory out of iCloud and iTunes/Finder backups.'
  s.author         = 'Dravya'
  s.homepage       = 'https://dravya.in'
  s.license        = { :type => 'UNLICENSED' }
  s.platforms      = { :ios => '15.1' }
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = '**/*.{h,m,mm,swift}'
end
