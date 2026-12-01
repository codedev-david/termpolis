/*
 * termpolis_winjob.node: one Windows Job Object per agent run, so Cancel ends the run's whole process tree
 * (PRC2, .superpowers/sdd/2026-11-17-lumopolis-5-spec-conformance/job-object-design.md).
 *
 * The run's first process is put in a new job in the same synchronous turn as its spawn. Every process it
 * starts after that is born inside the job and cannot leave it: the job sets no breakaway limit, so a
 * descendant that asks to break away is refused (ERROR_ACCESS_DENIED), and one that a nested job would let
 * break away silently stops at this job. Ending the run is one TerminateJobObject call; nothing is found by
 * pid, nothing is listed, and no pid is used after the spawn turn.
 *
 *   createJob()          -> an External that owns the job handle (its finalizer closes the handle)
 *   assign(job, pid)     -> 0, or the Win32 error code of OpenProcess / AssignProcessToJobObject;
 *                           ERROR_INVALID_PARAMETER (87) for a number that is not a pid (NaN, an infinity, a
 *                           fraction, below 1 or above 4294967295); a TypeError for a value that is not a number
 *   terminate(job)       -> 0, or the Win32 error code of TerminateJobObject. Every member exits with
 *                           kRunCancelledExitCode, "cancelled by Termpolis" (RUN_CANCELLED_EXIT_CODE in winJob.ts)
 *   activeCount(job)     -> how many processes are in the job now, or -1 when that cannot be read
 *   close(job)           -> closes the handle (idempotent); KILL_ON_JOB_CLOSE then ends every member
 *
 * Limits: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (the tree dies with the last handle, so also when Termpolis
 * exits or crashes) and JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION (a crashing member ends instead of
 * waiting on an error-report dialog). Nothing else.
 *
 * Endpoint security: this file talks to kernel32 only (plus the N-API calls into the host). The process is
 * opened with exactly the two rights AssignProcessToJobObject needs and the handle is closed straight away.
 * It never lists processes or a job's members, never reads or writes another process's memory and never
 * starts a thread in another process. tests/electron/winjobStatic.test.ts holds this file to that, over its
 * tokens (comments gone, line splices joined, adjacent strings merged): every name in it is on a closed list;
 * every function it names (Win32, N-API, C or its own) is only ever called directly by name, except the five
 * methods and the finalizer it hands to N-API, each in a slot the test pins token for token; its one typedef is
 * RunJob; it declares only its own names, each of its functions only by its one definition, with no label, so
 * nothing shadows a Win32 or N-API name; every use of a Win32, N-API or protected C name, and of this file's own
 * functions, type and constants, is pinned by the 3 tokens either side of it (USES in the test), so a change
 * here that adds, drops or moves one must update that pin in the same commit; its preprocessor lines and
 * binding.gyp are fixed (no macro, define, include folder or forced include can build or rename a call), and
 * binding.gyp makes MSVC warnings C4047 and C4024 errors, so a pointer passed where a number goes fails the
 * build; the job information classes are named constants; and the built module's import table is pinned.
 */
#ifndef NAPI_VERSION
#define NAPI_VERSION 8
#endif
#include <windows.h>
#include <node_api.h>

typedef struct RunJob {
  HANDLE handle; /* NULL once closed */
} RunJob;

/* Marks the Externals this module made, so an External from anywhere else is refused, never dereferenced. */
static const napi_type_tag kRunJobTag = { 0x7465726d706f6c69ULL, 0x732d77696e6a6f62ULL };

#define WINJOB_ARG_ERROR "ERR_WINJOB_ARG"

/* The exit code of every process terminate() ends: "cancelled by Termpolis". Bit 29 marks an
 * application-defined code, so it is never a Windows status. winJob.ts names it RUN_CANCELLED_EXIT_CODE. */
static const DWORD kRunCancelledExitCode = 0x20005450;

static void close_job(RunJob* job) {
  if (job->handle != NULL) {
    CloseHandle(job->handle);
    job->handle = NULL;
  }
}

static void finalize_job(napi_env env, void* data, void* hint) {
  RunJob* job = (RunJob*)data;
  (void)env;
  (void)hint;
  if (job == NULL) return;
  close_job(job);
  HeapFree(GetProcessHeap(), 0, job);
}

/* Throws an Error whose code is `code` and whose `winError` is the Win32 error. Returns NULL for the caller. */
static napi_value throw_win32(napi_env env, const char* code, const char* message, DWORD win_error) {
  napi_value js_code, js_message, error, number;
  if (napi_create_string_utf8(env, code, NAPI_AUTO_LENGTH, &js_code) == napi_ok &&
      napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &js_message) == napi_ok &&
      napi_create_error(env, js_code, js_message, &error) == napi_ok) {
    if (napi_create_uint32(env, (uint32_t)win_error, &number) == napi_ok) {
      napi_set_named_property(env, error, "winError", number);
    }
    napi_throw(env, error);
  } else {
    napi_throw_error(env, code, message);
  }
  return NULL;
}

/* The RunJob behind args[0], or NULL with a TypeError thrown when it is not one of this module's jobs. */
static RunJob* unwrap_job(napi_env env, size_t argc, napi_value* args) {
  napi_valuetype type;
  bool tagged = false;
  void* data = NULL;
  if (argc < 1 || napi_typeof(env, args[0], &type) != napi_ok || type != napi_external ||
      napi_check_object_type_tag(env, args[0], &kRunJobTag, &tagged) != napi_ok || !tagged ||
      napi_get_value_external(env, args[0], &data) != napi_ok || data == NULL) {
    napi_throw_type_error(env, WINJOB_ARG_ERROR, "expected a job from createJob()");
    return NULL;
  }
  return (RunJob*)data;
}

static napi_value number_of(napi_env env, double value) {
  napi_value result = NULL;
  napi_create_double(env, value, &result);
  return result;
}

static napi_value js_create_job(napi_env env, napi_callback_info info) {
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits;
  RunJob* job;
  napi_value external;
  HANDLE handle;
  DWORD error;
  (void)info;

  /* No name (nobody else can open it) and no security attributes (the handle is not inheritable). */
  handle = CreateJobObjectW(NULL, NULL);
  if (handle == NULL) return throw_win32(env, "ERR_WINJOB_CREATE", "CreateJobObjectW failed", GetLastError());

  ZeroMemory(&limits, sizeof(limits));
  limits.BasicLimitInformation.LimitFlags =
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  if (!SetInformationJobObject(handle, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
    error = GetLastError();
    CloseHandle(handle);
    return throw_win32(env, "ERR_WINJOB_LIMITS", "SetInformationJobObject failed", error);
  }

  job = (RunJob*)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(RunJob));
  if (job == NULL) {
    CloseHandle(handle);
    return throw_win32(env, "ERR_WINJOB_CREATE", "out of memory", ERROR_NOT_ENOUGH_MEMORY);
  }
  job->handle = handle;

  if (napi_create_external(env, job, finalize_job, NULL, &external) != napi_ok) {
    finalize_job(env, job, NULL);
    return throw_win32(env, "ERR_WINJOB_CREATE", "napi_create_external failed", ERROR_INVALID_FUNCTION);
  }
  /* From here the External owns the job: on any failure its finalizer closes the handle. */
  if (napi_type_tag_object(env, external, &kRunJobTag) != napi_ok) {
    close_job(job);
    return throw_win32(env, "ERR_WINJOB_CREATE", "napi_type_tag_object failed", ERROR_INVALID_FUNCTION);
  }
  return external;
}

static napi_value js_assign(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_valuetype type;
  double pid_value;
  DWORD pid;
  RunJob* job;
  HANDLE process;
  DWORD result;

  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) return NULL;
  job = unwrap_job(env, argc, args);
  if (job == NULL) return NULL;
  if (argc < 2 || napi_typeof(env, args[1], &type) != napi_ok || type != napi_number ||
      napi_get_value_double(env, args[1], &pid_value) != napi_ok) {
    napi_throw_type_error(env, WINJOB_ARG_ERROR, "expected a pid (a number)");
    return NULL;
  }
  /* A pid is a whole number from 1 to 4294967295, checked on the double before the conversion to DWORD,
   * which C leaves undefined for NaN, an infinity or a value out of range. Every comparison with NaN is
   * false, so NaN fails the range test. In range, the conversion is defined (it drops any fraction), so a
   * fraction is caught by converting back and comparing: no library call, nothing new imported. */
  if (!(pid_value >= 1.0 && pid_value <= 4294967295.0)) return number_of(env, ERROR_INVALID_PARAMETER);
  pid = (DWORD)pid_value;
  if ((double)pid != pid_value) return number_of(env, ERROR_INVALID_PARAMETER);
  if (job->handle == NULL) return number_of(env, ERROR_INVALID_HANDLE);

  /* Only what AssignProcessToJobObject needs. The handle lives for this call alone. */
  process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, FALSE, pid);
  if (process == NULL) return number_of(env, GetLastError());
  result = AssignProcessToJobObject(job->handle, process) ? 0 : GetLastError();
  CloseHandle(process);
  return number_of(env, result);
}

static napi_value js_terminate(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  RunJob* job;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) return NULL;
  job = unwrap_job(env, argc, args);
  if (job == NULL) return NULL;
  if (job->handle == NULL) return number_of(env, ERROR_INVALID_HANDLE);
  return number_of(env, TerminateJobObject(job->handle, kRunCancelledExitCode) ? 0 : GetLastError());
}

static napi_value js_active_count(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  RunJob* job;
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) return NULL;
  job = unwrap_job(env, argc, args);
  if (job == NULL) return NULL;
  if (job->handle == NULL) return number_of(env, -1);
  ZeroMemory(&accounting, sizeof(accounting));
  if (!QueryInformationJobObject(job->handle, JobObjectBasicAccountingInformation, &accounting,
                                 sizeof(accounting), NULL)) {
    return number_of(env, -1);
  }
  return number_of(env, (double)accounting.ActiveProcesses);
}

static napi_value js_close(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_value undefined = NULL;
  RunJob* job;
  if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) return NULL;
  job = unwrap_job(env, argc, args);
  if (job == NULL) return NULL;
  close_job(job);
  napi_get_undefined(env, &undefined);
  return undefined;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor props[] = {
    { "createJob", NULL, js_create_job, NULL, NULL, NULL, napi_enumerable, NULL },
    { "assign", NULL, js_assign, NULL, NULL, NULL, napi_enumerable, NULL },
    { "terminate", NULL, js_terminate, NULL, NULL, NULL, napi_enumerable, NULL },
    { "activeCount", NULL, js_active_count, NULL, NULL, NULL, napi_enumerable, NULL },
    { "close", NULL, js_close, NULL, NULL, NULL, napi_enumerable, NULL },
  };
  if (napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props) != napi_ok) return NULL;
  return exports;
}
