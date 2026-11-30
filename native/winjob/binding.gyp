# termpolis_winjob.node (PRC2): see winjob.c. Windows only; CI builds it with
#   npx node-gyp rebuild -C native/winjob --arch=x64
# and src/main/winJob.ts loads native/winjob/build/Release/termpolis_winjob.node in development.
{
  "targets": [
    {
      "target_name": "termpolis_winjob",
      "defines": ["NAPI_VERSION=8", "WIN32_LEAN_AND_MEAN", "UNICODE", "_UNICODE"],
      "conditions": [
        ["OS=='win'", { "sources": ["winjob.c"] }, { "type": "none" }]
      ]
    }
  ]
}
