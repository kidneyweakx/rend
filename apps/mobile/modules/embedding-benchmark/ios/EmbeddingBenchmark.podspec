require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'EmbeddingBenchmark'
  s.version        = package['version']
  s.summary        = 'Phase 0 process RSS probe for xrend embedding benchmarks'
  s.description    = 'A local benchmark-only Expo module that reads the current process resident set size.'
  s.license        = 'MIT'
  s.author         = 'xrend'
  s.homepage       = 'https://xrend.app'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { :git => 'https://example.invalid/xrend-embedding-benchmark.git', :tag => s.version.to_s }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,mm,swift}'
end
