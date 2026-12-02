export type ErrorCode =
  | 'ERR_AGY_NOT_FOUND'
  | 'ERR_INVALID_HOME_NAME'
  | 'ERR_HOME_NOT_FOUND'
  | 'ERR_REMOVE_NEEDS_CONFIRM'
  | 'ERR_DIR_NOT_FOUND'
  | 'ERR_WINDOWS_ONLY'
  | 'ERR_NO_FREE_PROFILE'
  | 'ERR_UNSAFE_ENV'
  | 'ERR_GRANT_NEEDS_SANDBOX';

const ERROR_MESSAGES: Record<ErrorCode, string> = {
  ERR_AGY_NOT_FOUND: "`agy` không tìm thấy trong PATH. Cài đặt `agy` và đảm bảo nó có trong PATH.",
  ERR_INVALID_HOME_NAME: "Tên '{name}' không hợp lệ. Chỉ dùng chữ, số, '-' và '_' (tối đa 32 ký tự, bắt đầu bằng chữ hoặc số).",
  ERR_HOME_NOT_FOUND: "Profile '{name}' không tồn tại. Chạy `agyp list` để xem danh sách, hoặc `agyp exec {name}` để tạo mới.",
  ERR_REMOVE_NEEDS_CONFIRM: "Xóa profile '{name}' sẽ xóa luôn đăng nhập và lịch sử hội thoại của nó. Chạy lại với `--yes` để xác nhận.",
  ERR_DIR_NOT_FOUND: "The folder '{dir}' does not exist.",
  ERR_WINDOWS_ONLY: "`agyp {command}` is for Windows. On macOS and Linux use `agyp exec <name>`; the first run asks you to sign in.",
  ERR_NO_FREE_PROFILE: 'No profile is logged in, idle and reporting its quota. See `agyp usage` and `agyp list`.',
  ERR_UNSAFE_ENV: 'Refusing to start agy: the environment for profile {name} lacks {what}. Without it agy could use your real Windows login (Credential Manager).',
  ERR_GRANT_NEEDS_SANDBOX: '--grant gives folders to the AppContainer, so it needs --sandbox. Without --sandbox agy runs as you and can already reach them.',
};

export class AgyParallelError extends Error {
  readonly code: ErrorCode;
  readonly exitCode = 1;

  constructor(code: ErrorCode, context?: Record<string, string>) {
    let message = ERROR_MESSAGES[code];
    if (context) {
      for (const [key, val] of Object.entries(context)) {
        message = message.replaceAll(`{${key}}`, val);
      }
    }
    super(message);
    this.code = code;
    this.name = 'AgyParallelError';
  }
}
