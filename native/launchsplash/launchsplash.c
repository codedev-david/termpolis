// launchsplash.node (Windows only, 1.65.1): draws Termpolis's launch splash over the window while a held launch
// keeps Chromium from painting (see src/main/launchSplash.ts for why and when).
//
// Everything here is plain Win32/GDI, so it shows the moment the window exists: no GPU, no compositor. JavaScript
// composes the picture (launchSplashFrame.ts) and hands over its BGRA pixels; this file only puts them in an owned,
// non-activating popup that sits exactly over the window, and draws up to two lines of text on top with GDI, one of
// which can pulse. Clicks fall through to the window underneath.
//
// It is a Node-API module that links against nothing from Node: every napi_* function is looked up in the host
// executable (Electron exports them), so it is built with the Windows SDK alone and is not tied to an Electron ABI.

#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

// ---- the slice of Node-API this file uses ------------------------------------------------------------------------
typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status;
typedef napi_value (*napi_callback)(napi_env env, napi_callback_info info);

typedef napi_status (*fn_get_cb_info)(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
typedef napi_status (*fn_get_buffer_info)(napi_env, napi_value, void **, size_t *);
typedef napi_status (*fn_get_value_int32)(napi_env, napi_value, int32_t *);
typedef napi_status (*fn_get_value_string_utf16)(napi_env, napi_value, uint16_t *, size_t, size_t *);
typedef napi_status (*fn_create_function)(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
typedef napi_status (*fn_set_named_property)(napi_env, napi_value, const char *, napi_value);
typedef napi_status (*fn_get_boolean)(napi_env, int, napi_value *);
typedef napi_status (*fn_create_buffer_copy)(napi_env, size_t, const void *, void **, napi_value *);
typedef napi_status (*fn_get_undefined)(napi_env, napi_value *);

static fn_get_cb_info p_get_cb_info;
static fn_get_buffer_info p_get_buffer_info;
static fn_get_value_int32 p_get_value_int32;
static fn_get_value_string_utf16 p_get_value_string_utf16;
static fn_create_function p_create_function;
static fn_set_named_property p_set_named_property;
static fn_get_boolean p_get_boolean;
static fn_create_buffer_copy p_create_buffer_copy;
static fn_get_undefined p_get_undefined;

static int bind_napi(void) {
  HMODULE host = GetModuleHandleW(NULL);
  if (!host) return 0;
  p_get_cb_info = (fn_get_cb_info)GetProcAddress(host, "napi_get_cb_info");
  p_get_buffer_info = (fn_get_buffer_info)GetProcAddress(host, "napi_get_buffer_info");
  p_get_value_int32 = (fn_get_value_int32)GetProcAddress(host, "napi_get_value_int32");
  p_get_value_string_utf16 = (fn_get_value_string_utf16)GetProcAddress(host, "napi_get_value_string_utf16");
  p_create_function = (fn_create_function)GetProcAddress(host, "napi_create_function");
  p_set_named_property = (fn_set_named_property)GetProcAddress(host, "napi_set_named_property");
  p_get_boolean = (fn_get_boolean)GetProcAddress(host, "napi_get_boolean");
  p_create_buffer_copy = (fn_create_buffer_copy)GetProcAddress(host, "napi_create_buffer_copy");
  p_get_undefined = (fn_get_undefined)GetProcAddress(host, "napi_get_undefined");
  return p_get_cb_info && p_get_buffer_info && p_get_value_int32 && p_get_value_string_utf16 && p_create_function &&
         p_set_named_property && p_get_boolean && p_create_buffer_copy && p_get_undefined;
}

// ---- the window ------------------------------------------------------------------------------------------------
#define TEXT_SLOTS 2
#define MAX_TEXT 512
#define TIMER_ID 1
#define TIMER_MS 40

typedef struct {
  int used;
  WCHAR text[MAX_TEXT];
  RECT rect;        // in the splash's client coordinates
  int font_px;      // em height in physical px
  int spacing_px;   // extra space between letters
  COLORREF a, b;    // the colour, and the colour it pulses to (same when it does not pulse)
  int pulse_ms;     // full period, 0 = steady
  int wrap;         // centred and wrapped onto lines, from the top; otherwise one centred line
  HFONT font;
} TextSlot;

static HWND g_wnd;
static HBITMAP g_bmp;
static void *g_bits;
static int g_w, g_h;
static TextSlot g_text[TEXT_SLOTS];
static DWORD g_start;
static const WCHAR CLASS_NAME[] = L"TermpolisLaunchSplash";

static COLORREF mix(COLORREF a, COLORREF b, double t) {
  int r = (int)(GetRValue(a) + (GetRValue(b) - GetRValue(a)) * t + 0.5);
  int g = (int)(GetGValue(a) + (GetGValue(b) - GetGValue(a)) * t + 0.5);
  int bl = (int)(GetBValue(a) + (GetBValue(b) - GetBValue(a)) * t + 0.5);
  return RGB(r, g, bl);
}

static COLORREF slot_color(const TextSlot *s) {
  if (s->pulse_ms <= 0) return s->a;
  double phase = (double)((GetTickCount() - g_start) % (DWORD)s->pulse_ms) / (double)s->pulse_ms;
  double t = 0.5 - 0.5 * cos(phase * 2.0 * 3.14159265358979); // 0 -> 1 -> 0, eased like CSS ease-in-out
  return mix(s->a, s->b, t);
}

static void paint(HDC dc, const RECT *clip) {
  int cw = clip->right - clip->left, ch = clip->bottom - clip->top;
  if (cw <= 0 || ch <= 0) return;
  // Drawn off screen at the size of what needs repainting (a pulse repaints one line), then copied over.
  HDC mem = CreateCompatibleDC(dc);
  HBITMAP back = CreateCompatibleBitmap(dc, cw, ch);
  HGDIOBJ oldBack = SelectObject(mem, back);
  SetViewportOrgEx(mem, -clip->left, -clip->top, NULL);
  if (g_bmp) {
    HDC src = CreateCompatibleDC(dc);
    HGDIOBJ old = SelectObject(src, g_bmp);
    BitBlt(mem, clip->left, clip->top, cw, ch, src, clip->left, clip->top, SRCCOPY);
    SelectObject(src, old);
    DeleteDC(src);
  }
  SetBkMode(mem, TRANSPARENT);
  for (int i = 0; i < TEXT_SLOTS; i++) {
    TextSlot *s = &g_text[i];
    if (!s->used || !s->font) continue;
    HGDIOBJ oldFont = SelectObject(mem, s->font);
    SetTextColor(mem, slot_color(s));
    SetTextCharacterExtra(mem, s->spacing_px);
    RECT r = s->rect;
    UINT fmt = DT_CENTER | DT_NOPREFIX | (s->wrap ? DT_WORDBREAK : (DT_SINGLELINE | DT_VCENTER));
    if (s->wrap == 2) {
      // Anchored at the bottom: the wrapped lines grow up from the rect's bottom edge.
      RECT m = r;
      DrawTextW(mem, s->text, -1, &m, fmt | DT_CALCRECT);
      r.top = r.bottom - (m.bottom - m.top);
    }
    DrawTextW(mem, s->text, -1, &r, fmt);
    SelectObject(mem, oldFont);
  }
  BitBlt(dc, clip->left, clip->top, cw, ch, mem, clip->left, clip->top, SRCCOPY);
  SelectObject(mem, oldBack);
  DeleteObject(back);
  DeleteDC(mem);
}

static LRESULT CALLBACK wndproc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  switch (msg) {
    case WM_NCHITTEST: return HTTRANSPARENT;        // clicks go to the window underneath (same thread)
    case WM_MOUSEACTIVATE: return MA_NOACTIVATE;
    case WM_ERASEBKGND: return 1;
    case WM_PAINT: {
      PAINTSTRUCT ps;
      HDC dc = BeginPaint(hwnd, &ps);
      paint(dc, &ps.rcPaint);
      EndPaint(hwnd, &ps);
      return 0;
    }
    case WM_TIMER:
      for (int i = 0; i < TEXT_SLOTS; i++)
        if (g_text[i].used && g_text[i].pulse_ms > 0) InvalidateRect(hwnd, &g_text[i].rect, FALSE);
      return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

static int set_frame(const void *pixels, size_t len, int w, int h) {
  if (w <= 0 || h <= 0 || len < (size_t)w * (size_t)h * 4) return 0;
  BITMAPINFO bi;
  memset(&bi, 0, sizeof bi);
  bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  bi.bmiHeader.biWidth = w;
  bi.bmiHeader.biHeight = -h; // top-down, like the buffer
  bi.bmiHeader.biPlanes = 1;
  bi.bmiHeader.biBitCount = 32;
  bi.bmiHeader.biCompression = BI_RGB;
  void *bits = NULL;
  HBITMAP bmp = CreateDIBSection(NULL, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
  if (!bmp || !bits) return 0;
  memcpy(bits, pixels, (size_t)w * (size_t)h * 4);
  if (g_bmp) DeleteObject(g_bmp);
  g_bmp = bmp;
  g_bits = bits;
  g_w = w;
  g_h = h;
  return 1;
}

static void destroy(void) {
  if (g_wnd) { KillTimer(g_wnd, TIMER_ID); DestroyWindow(g_wnd); g_wnd = NULL; }
  if (g_bmp) { DeleteObject(g_bmp); g_bmp = NULL; g_bits = NULL; }
  for (int i = 0; i < TEXT_SLOTS; i++) {
    if (g_text[i].font) DeleteObject(g_text[i].font);
    memset(&g_text[i], 0, sizeof g_text[i]);
  }
}

// ---- the JavaScript side -----------------------------------------------------------------------------------------
static napi_value ret_bool(napi_env env, int v) {
  napi_value out = NULL;
  p_get_boolean(env, v, &out);
  return out;
}

static int arg_int(napi_env env, napi_value v, int32_t *out) { return p_get_value_int32(env, v, out) == 0; }

// show(ownerHandle: Buffer, x, y, w, h, bgra: Buffer): boolean — puts the splash up (or moves and repaints it).
static napi_value js_show(napi_env env, napi_callback_info info) {
  size_t argc = 6;
  napi_value argv[6];
  if (p_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0 || argc < 6) return ret_bool(env, 0);
  void *handle = NULL, *pixels = NULL;
  size_t handleLen = 0, pixelsLen = 0;
  int32_t x, y, w, h;
  if (p_get_buffer_info(env, argv[0], &handle, &handleLen) != 0 || handleLen < sizeof(HWND)) return ret_bool(env, 0);
  if (!arg_int(env, argv[1], &x) || !arg_int(env, argv[2], &y) || !arg_int(env, argv[3], &w) || !arg_int(env, argv[4], &h))
    return ret_bool(env, 0);
  if (p_get_buffer_info(env, argv[5], &pixels, &pixelsLen) != 0) return ret_bool(env, 0);
  HWND owner = NULL;
  memcpy(&owner, handle, sizeof(HWND));
  if (!owner || !IsWindow(owner)) return ret_bool(env, 0);
  if (!set_frame(pixels, pixelsLen, w, h)) return ret_bool(env, 0);

  if (!g_wnd) {
    HINSTANCE inst = GetModuleHandleW(NULL);
    WNDCLASSEXW wc;
    memset(&wc, 0, sizeof wc);
    wc.cbSize = sizeof wc;
    wc.lpfnWndProc = wndproc;
    wc.hInstance = inst;
    wc.hCursor = LoadCursor(NULL, IDC_APPSTARTING);
    wc.lpszClassName = CLASS_NAME;
    RegisterClassExW(&wc); // a second registration fails harmlessly
    g_wnd = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, CLASS_NAME, L"Termpolis", WS_POPUP, x, y, w, h, owner,
                            NULL, inst, NULL);
    if (!g_wnd) { destroy(); return ret_bool(env, 0); }
    g_start = GetTickCount();
    SetTimer(g_wnd, TIMER_ID, TIMER_MS, NULL);
    SetWindowPos(g_wnd, NULL, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
    ShowWindow(g_wnd, SW_SHOWNOACTIVATE);
  } else {
    SetWindowPos(g_wnd, NULL, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
  }
  InvalidateRect(g_wnd, NULL, FALSE);
  UpdateWindow(g_wnd);
  return ret_bool(env, 1);
}

// text(slot, text, left, top, right, bottom, fontPx, spacingPx, colorA, colorB, pulseMs, wrap): boolean
static napi_value js_text(napi_env env, napi_callback_info info) {
  size_t argc = 12;
  napi_value argv[12];
  if (p_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0 || argc < 12) return ret_bool(env, 0);
  int32_t v[12];
  for (int i = 2; i < 12; i++) if (!arg_int(env, argv[i], &v[i])) return ret_bool(env, 0);
  if (!arg_int(env, argv[0], &v[0]) || v[0] < 0 || v[0] >= TEXT_SLOTS) return ret_bool(env, 0);
  TextSlot *s = &g_text[v[0]];
  size_t got = 0;
  if (p_get_value_string_utf16(env, argv[1], (uint16_t *)s->text, MAX_TEXT, &got) != 0) return ret_bool(env, 0);
  SetRect(&s->rect, v[2], v[3], v[4], v[5]);
  if (s->font) DeleteObject(s->font);
  s->font_px = v[6];
  s->font = CreateFontW(-v[6], 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                        CLIP_DEFAULT_PRECIS, ANTIALIASED_QUALITY, DEFAULT_PITCH | FF_SWISS, L"Segoe UI");
  s->spacing_px = v[7];
  s->a = RGB((v[8] >> 16) & 255, (v[8] >> 8) & 255, v[8] & 255);
  s->b = RGB((v[9] >> 16) & 255, (v[9] >> 8) & 255, v[9] & 255);
  s->pulse_ms = v[10];
  s->wrap = v[11];
  s->used = 1;
  if (g_wnd) InvalidateRect(g_wnd, NULL, FALSE);
  return ret_bool(env, 1);
}

// close(): boolean — takes the splash down; true when one was up.
static napi_value js_close(napi_env env, napi_callback_info info) {
  (void)info;
  int was = g_wnd != NULL;
  destroy();
  return ret_bool(env, was);
}

// keep(pid, megabytes): boolean - asks Windows to leave that much of this process, or of a child of it, in memory when
// the computer runs out (src/main/keepInMemory.ts). A user may do this without being an administrator; the right to ask
// for more than Windows gives by default is only switched off until it is used.
static napi_value js_keep(napi_env env, napi_callback_info info) {
  static int allowed = 0;
  size_t argc = 2;
  napi_value argv[2];
  int32_t pid, mb;
  if (p_get_cb_info(env, info, &argc, argv, NULL, NULL) != 0 || argc < 2) return ret_bool(env, 0);
  if (!arg_int(env, argv[0], &pid) || !arg_int(env, argv[1], &mb) || pid <= 0 || mb <= 0) return ret_bool(env, 0);
  if (!allowed) {
    HANDLE token;
    if (OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES, &token)) {
      TOKEN_PRIVILEGES tp;
      tp.PrivilegeCount = 1;
      tp.Privileges[0].Attributes = SE_PRIVILEGE_ENABLED;
      if (LookupPrivilegeValueW(NULL, SE_INC_WORKING_SET_NAME, &tp.Privileges[0].Luid) &&
          AdjustTokenPrivileges(token, FALSE, &tp, 0, NULL, NULL))
        allowed = 1;
      CloseHandle(token);
    }
  }
  HANDLE process = OpenProcess(PROCESS_SET_QUOTA, FALSE, (DWORD)pid);
  if (!process) return ret_bool(env, 0);
  SIZE_T least = (SIZE_T)mb * 1024 * 1024;
  // The most is not a limit (MAX_DISABLE), but it has to be above the least.
  BOOL ok = SetProcessWorkingSetSizeEx(process, least, least * 4, QUOTA_LIMITS_HARDWS_MIN_ENABLE | QUOTA_LIMITS_HARDWS_MAX_DISABLE);
  CloseHandle(process);
  return ret_bool(env, ok != 0);
}

// snapshot(): Buffer | undefined — what the splash shows right now (BGRA, top-down, its width x height), drawn the
// way WM_PAINT draws it. For tests: the screen itself may not be readable (a locked session).
static napi_value js_snapshot(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value out = NULL;
  p_get_undefined(env, &out);
  if (!g_wnd || !g_bmp) return out;
  HDC screen = GetDC(NULL);
  HDC mem = CreateCompatibleDC(screen);
  BITMAPINFO bi;
  memset(&bi, 0, sizeof bi);
  bi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
  bi.bmiHeader.biWidth = g_w;
  bi.bmiHeader.biHeight = -g_h;
  bi.bmiHeader.biPlanes = 1;
  bi.bmiHeader.biBitCount = 32;
  bi.bmiHeader.biCompression = BI_RGB;
  void *bits = NULL;
  HBITMAP dib = CreateDIBSection(screen, &bi, DIB_RGB_COLORS, &bits, NULL, 0);
  if (dib && bits) {
    HGDIOBJ old = SelectObject(mem, dib);
    RECT all = {0, 0, g_w, g_h};
    paint(mem, &all);
    GdiFlush();
    napi_value buf = NULL;
    if (p_create_buffer_copy(env, (size_t)g_w * (size_t)g_h * 4, bits, NULL, &buf) == 0) out = buf;
    SelectObject(mem, old);
  }
  if (dib) DeleteObject(dib);
  DeleteDC(mem);
  ReleaseDC(NULL, screen);
  return out;
}

__declspec(dllexport) int32_t node_api_module_get_api_version_v1(void) { return 8; }

__declspec(dllexport) napi_value napi_register_module_v1(napi_env env, napi_value exports) {
  if (!bind_napi()) return exports;
  napi_value fn;
  if (p_create_function(env, "show", 4, js_show, NULL, &fn) == 0) p_set_named_property(env, exports, "show", fn);
  if (p_create_function(env, "text", 4, js_text, NULL, &fn) == 0) p_set_named_property(env, exports, "text", fn);
  if (p_create_function(env, "close", 5, js_close, NULL, &fn) == 0) p_set_named_property(env, exports, "close", fn);
  if (p_create_function(env, "keep", 4, js_keep, NULL, &fn) == 0) p_set_named_property(env, exports, "keep", fn);
  if (p_create_function(env, "snapshot", 8, js_snapshot, NULL, &fn) == 0) p_set_named_property(env, exports, "snapshot", fn);
  return exports;
}
