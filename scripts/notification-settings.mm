// Reads macOS's notification authorization for this app, silently.
//
// Exports `authorizationStatus(): Promise<string>`, resolving to one of
// "authorized", "provisional", "denied", "notDetermined" or "unknown"
// (ephemeral authorization is iOS-only). It calls only
// getNotificationSettingsWithCompletionHandler:, so it never asks the user
// for permission and never posts a notification.
//
// macOS keys the answer to the calling process's bundle, so this runs inside
// Electron's main process as a Node addon, never as a helper executable.
// scripts/build-notification-settings.mjs builds it.

#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>

namespace {

constexpr int64_t kReadTimeoutSeconds = 5;

struct Read {
  napi_async_work work = nullptr;
  napi_deferred deferred = nullptr;
  const char *status = "unknown";
};

const char *Name(UNAuthorizationStatus status) {
  switch (status) {
    case UNAuthorizationStatusAuthorized: return "authorized";
    case UNAuthorizationStatusProvisional: return "provisional";
    case UNAuthorizationStatusDenied: return "denied";
    case UNAuthorizationStatusNotDetermined: return "notDetermined";
  }
  return "unknown";
}

// Runs on a libuv worker thread, so the wait never blocks the main process.
void Execute(napi_env, void *data) {
  Read *read = static_cast<Read *>(data);
  @autoreleasepool {
    // Without a bundle identifier (a bare node binary), UNUserNotificationCenter
    // raises instead of answering.
    if (NSBundle.mainBundle.bundleIdentifier == nil) return;
    __block const char *answer = "unknown";
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    @try {
      [UNUserNotificationCenter.currentNotificationCenter
          getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            answer = Name(settings.authorizationStatus);
            dispatch_semaphore_signal(done);
          }];
    } @catch (NSException *) {
      return;
    }
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, kReadTimeoutSeconds * NSEC_PER_SEC)) == 0) {
      read->status = answer;
    }
  }
}

void Complete(napi_env env, napi_status, void *data) {
  Read *read = static_cast<Read *>(data);
  napi_value value;
  if (napi_create_string_utf8(env, read->status, NAPI_AUTO_LENGTH, &value) == napi_ok) {
    napi_resolve_deferred(env, read->deferred, value);
  } else {
    napi_value message;
    napi_create_string_utf8(env, "notification settings read failed", NAPI_AUTO_LENGTH, &message);
    napi_value error;
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, read->deferred, error);
  }
  napi_delete_async_work(env, read->work);
  delete read;
}

napi_value AuthorizationStatus(napi_env env, napi_callback_info) {
  Read *read = new Read();
  napi_value promise;
  napi_value name;
  if (napi_create_promise(env, &read->deferred, &promise) != napi_ok
      || napi_create_string_utf8(env, "notificationSettings", NAPI_AUTO_LENGTH, &name) != napi_ok
      || napi_create_async_work(env, nullptr, name, Execute, Complete, read, &read->work) != napi_ok
      || napi_queue_async_work(env, read->work) != napi_ok) {
    delete read;
    napi_throw_error(env, nullptr, "could not start the notification settings read");
    return nullptr;
  }
  return promise;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_value fn;
  if (napi_create_function(env, "authorizationStatus", NAPI_AUTO_LENGTH, AuthorizationStatus, nullptr, &fn) != napi_ok
      || napi_set_named_property(env, exports, "authorizationStatus", fn) != napi_ok) {
    napi_throw_error(env, nullptr, "could not export authorizationStatus");
    return nullptr;
  }
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
