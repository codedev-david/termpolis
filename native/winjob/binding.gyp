# termpolis_winjob.node (PRC2): see winjob.c. Windows only; CI builds it with
#   npx node-gyp rebuild -C native/winjob --arch=x64
# and src/main/winJob.ts loads native/winjob/build/Release/termpolis_winjob.node in development.
# /we4047 and /we4024 make MSVC refuse a pointer used as a number (a shadowed napi_ok or exit code), C4047 and C4024.
{
  "targets": [
    {
      "target_name": "termpolis_winjob",
      "defines": ["NAPI_VERSION=8", "WIN32_LEAN_AND_MEAN", "UNICODE", "_UNICODE"],
      "msvs_settings": { "VCCLCompilerTool": { "AdditionalOptions": ["/we4047", "/we4024"] } },
      "conditions": [
        ["OS=='win'", { "sources": ["winjob.c"] }, { "type": "none" }]
      ]
    }
  ]
}
