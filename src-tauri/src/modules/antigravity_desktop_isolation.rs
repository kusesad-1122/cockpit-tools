#[cfg(target_os = "windows")]
use std::os::windows::fs::MetadataExt;
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    process::Command,
};

use crate::models::Account;

const FILE_STORAGE_ENV: &str = "AGY_CLI_FORCE_FILE_TOKEN_STORAGE";
#[cfg(target_os = "windows")]
const WINDOWS_REPARSE_POINT: u32 = 0x400;

pub(crate) struct IsolatedDesktop {
    home: PathBuf,
    #[cfg(target_os = "macos")]
    open_shim_dir: Option<PathBuf>,
}

fn is_plain_directory(metadata: &fs::Metadata) -> bool {
    #[cfg(target_os = "windows")]
    {
        metadata.is_dir() && metadata.file_attributes() & WINDOWS_REPARSE_POINT == 0
    }
    #[cfg(not(target_os = "windows"))]
    {
        !metadata.file_type().is_symlink() && metadata.is_dir()
    }
}

#[cfg(target_os = "macos")]
fn external_macos_clone_home(profile: &Path) -> Option<PathBuf> {
    let antigravity = profile.file_name()?.to_str()?;
    if !antigravity.eq_ignore_ascii_case("Antigravity") {
        return None;
    }
    let app_support = profile.parent()?;
    if !app_support
        .file_name()?
        .to_str()?
        .eq_ignore_ascii_case("Application Support")
    {
        return None;
    }
    let library = app_support.parent()?;
    if !library
        .file_name()?
        .to_str()?
        .eq_ignore_ascii_case("Library")
    {
        return None;
    }
    let candidate = library.parent()?.to_path_buf();
    let metadata = fs::symlink_metadata(&candidate).ok()?;
    if !is_plain_directory(&metadata) {
        return None;
    }
    let real_home = dirs::home_dir()?.canonicalize().ok()?;
    let candidate_canon = candidate.canonicalize().ok()?;
    if candidate_canon == real_home {
        return None;
    }
    Some(candidate)
}

fn resolve_instance_home(instance_id: &str, profile: Option<&Path>) -> Result<PathBuf, String> {
    #[cfg(target_os = "macos")]
    if let Some(profile) = profile {
        if let Some(external) = external_macos_clone_home(profile) {
            return Ok(external);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = profile;
    instance_home(instance_id)
}

pub(crate) fn instance_gemini_dir(
    instance_id: &str,
    profile: Option<&Path>,
) -> Result<Option<PathBuf>, String> {
    let home = resolve_instance_home(instance_id, profile)?;
    let gemini = home.join(".gemini");
    for path in [home.parent().expect("instance home parent"), &home, &gemini] {
        match fs::symlink_metadata(path) {
            Ok(metadata) if is_plain_directory(&metadata) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err("无法读取 Antigravity 独立登录目录".into()),
        }
    }
    Ok(Some(gemini))
}

pub(crate) fn read_instance_credential(
    instance_id: &str,
    profile: Option<&Path>,
) -> Result<Option<super::antigravity_credential::AntigravitySystemCredential>, String> {
    let Some(gemini) = instance_gemini_dir(instance_id, profile)? else {
        return Ok(None);
    };
    super::antigravity_credential::read_antigravity_instance_credential_dir(&gemini)
}

fn language_server_binary_path(executable: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        // Support both /Applications/Antigravity.app and
        // /Applications/Antigravity.app/Contents/MacOS/Antigravity.
        let mut cursor = Some(executable);
        while let Some(path) = cursor {
            if path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
            {
                return path
                    .join("Contents")
                    .join("Resources")
                    .join("bin")
                    .join("language_server");
            }
            cursor = path.parent();
        }
        executable
            .parent()
            .and_then(Path::parent)
            .unwrap_or(executable)
            .join("Resources")
            .join("bin")
            .join("language_server")
    }
    #[cfg(not(target_os = "macos"))]
    {
        executable
            .with_file_name("resources")
            .join("bin")
            .join("language_server.exe")
    }
}

#[cfg(target_os = "macos")]
fn ensure_macos_open_shim(home: &Path) -> Result<Option<PathBuf>, String> {
    use std::os::unix::fs::PermissionsExt;

    let Some(real_home) = dirs::home_dir() else {
        return Ok(None);
    };
    let local_dir = home.join(".local");
    let bin_dir = local_dir.join("bin");
    ensure_directory(&local_dir)?;
    ensure_directory(&bin_dir)?;
    let shim_path = bin_dir.join("open");
    if let Ok(meta) = fs::symlink_metadata(&shim_path) {
        if meta.file_type().is_symlink() {
            return Err("Antigravity 独立登录目录的 open 包装脚本不能是符号链接".into());
        }
    }
    let escaped_home = real_home
        .to_string_lossy()
        .replace('\'', "'\\''");
    let script = format!(
        "#!/bin/zsh\nexec /usr/bin/env -u {FILE_STORAGE_ENV} -u ANTIGRAVITY_USER_DATA_DIR HOME='{escaped_home}' /usr/bin/open \"$@\"\n"
    );
    let needs_write = fs::read_to_string(&shim_path)
        .map(|existing| existing != script)
        .unwrap_or(true);
    if needs_write {
        fs::write(&shim_path, script)
            .map_err(|error| format!("写入 Antigravity 防环境污染 open 包装失败: {error}"))?;
    }
    fs::set_permissions(&shim_path, fs::Permissions::from_mode(0o755))
        .map_err(|error| format!("设置 open 包装权限失败: {error}"))?;
    Ok(Some(bin_dir))
}

impl IsolatedDesktop {
    pub(crate) fn prepare(
        executable: &Path,
        instance_id: &str,
        profile: &Path,
        other_profiles: impl IntoIterator<Item = PathBuf>,
    ) -> Result<Self, String> {
        let profile = canonical_profile(profile)?;
        for other in other_profiles {
            let other = match other.canonicalize() {
                Ok(path) => path,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(format!("无法检查其他 Antigravity 实例目录: {error}")),
            };
            if profile.starts_with(&other) || other.starts_with(&profile) {
                return Err("Antigravity 独立实例目录不能与其他实例目录重叠".into());
            }
        }

        let server = language_server_binary_path(executable);
        let supported = File::open(&server)
            .and_then(|file| supports_file_storage(file))
            .unwrap_or(false);
        if !supported {
            return Err("此 Antigravity 版本不支持独立登录存储，请更新 Antigravity 后重试".into());
        }

        let home = resolve_instance_home(instance_id, Some(&profile))?;
        for path in [
            home.parent().expect("instance home parent"),
            &home,
            &home.join(".gemini"),
        ] {
            ensure_directory(path)?;
        }
        #[cfg(target_os = "macos")]
        let open_shim_dir = ensure_macos_open_shim(&home)?;
        Ok(Self {
            home,
            #[cfg(target_os = "macos")]
            open_shim_dir,
        })
    }

    pub(crate) fn write_account(&self, account: &Account) -> Result<(), String> {
        super::antigravity_credential::write_antigravity_instance_credential(
            &self.home.join(".gemini"),
            account,
        )
    }

    pub(crate) fn configure(&self, command: &mut Command) {
        // The Electron main process resolves .gemini through os.homedir();
        // the bundled language server inherits this home and file-storage mode.
        #[cfg(target_os = "windows")]
        command.env("USERPROFILE", &self.home);
        #[cfg(target_os = "macos")]
        {
            command.env("HOME", &self.home);
            if let Some(ref shim_dir) = self.open_shim_dir {
                let current_path = std::env::var_os("PATH").unwrap_or_default();
                let mut paths = vec![shim_dir.clone()];
                paths.extend(std::env::split_paths(&current_path));
                if let Ok(joined) = std::env::join_paths(paths) {
                    command.env("PATH", joined);
                }
            }
        }
        command
            .env(FILE_STORAGE_ENV, "1")
            .env_remove("ANTIGRAVITY_GEMINI_DIR")
            .env_remove("ANTIGRAVITY_APP_DATA_DIR")
            .env_remove("JETSKI_OAUTH_TOKEN");
    }
}

fn canonical_profile(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || !path.is_dir() {
        return Err("Antigravity 独立实例需要已存在的绝对目录".into());
    }
    path.canonicalize()
        .map_err(|error| format!("无法检查 Antigravity 实例目录: {error}"))
}

pub(crate) fn validate_profile_arguments(args: &[String]) -> Result<(), String> {
    if args.iter().any(|arg| {
        arg.split('=')
            .next()
            .and_then(|flag| {
                flag.strip_prefix("--")
                    .or_else(|| flag.strip_prefix(['-', '/']))
            })
            .is_some_and(|flag| flag.eq_ignore_ascii_case("user-data-dir"))
    }) {
        return Err("Antigravity 独立实例的自定义参数不能覆盖 --user-data-dir".into());
    }
    Ok(())
}

fn instance_home(instance_id: &str) -> Result<PathBuf, String> {
    let id = uuid::Uuid::parse_str(instance_id).map_err(|_| "Antigravity 实例 ID 无效")?;
    let local = dirs::data_local_dir().ok_or("无法定位用户的本地应用数据目录")?;
    Ok(local.join("CockpitTools-Antigravity").join(id.to_string()))
}

fn ensure_directory(path: &Path) -> Result<(), String> {
    match fs::create_dir(path) {
        Ok(()) => {}
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
        Err(err) => return Err(format!("创建 Antigravity 独立实例目录失败: {err}")),
    }
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("无法检查 Antigravity 独立实例目录: {error}"))?;
    if !is_plain_directory(&metadata) {
        return Err("Antigravity 独立登录目录不能是链接或重解析点".into());
    }
    Ok(())
}

fn supports_file_storage(mut reader: impl Read) -> io::Result<bool> {
    let marker = FILE_STORAGE_ENV.as_bytes();
    let mut buffer = [0; 64 * 1024];
    let mut retained = 0;
    loop {
        let bytes_read = reader.read(&mut buffer[retained..])?;
        if bytes_read == 0 {
            return Ok(false);
        }
        let end = retained + bytes_read;
        if buffer[..end]
            .windows(marker.len())
            .any(|window| window == marker)
        {
            return Ok(true);
        }
        retained = end.min(marker.len() - 1);
        buffer.copy_within(end - retained..end, 0);
    }
}

pub(crate) fn delete_home(instance_id: &str) -> Result<(), String> {
    let home = instance_home(instance_id)?;
    for path in [home.parent().expect("instance home parent"), &home] {
        match fs::symlink_metadata(path) {
            Ok(metadata) if is_plain_directory(&metadata) => {}
            Ok(_) => return Err("Antigravity 独立登录目录不能是链接或重解析点".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(format!("无法检查 Antigravity 独立实例目录: {error}")),
        }
    }
    trash::delete(&home)
        .map_err(|error| format!("移动 Antigravity 实例登录目录到回收站失败: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_storage_requires_the_explicit_runtime_setting() {
        assert!(!supports_file_storage(&b"SSH_CONNECTION"[..]).unwrap());
        let mut bytes = vec![0; 64 * 1024 - 10];
        bytes.extend_from_slice(FILE_STORAGE_ENV.as_bytes());
        assert!(supports_file_storage(&bytes[..]).unwrap());
    }

    #[test]
    fn profile_arguments_cannot_redirect_the_child_to_another_instance() {
        for flag in [
            "--user-data-dir",
            "--USER-DATA-DIR=C:\\Other",
            "-user-data-dir",
            "/user-data-dir",
        ] {
            assert!(validate_profile_arguments(&[flag.into()]).is_err());
        }
        assert!(validate_profile_arguments(&["--".into(), "--user-data-dir".into()]).is_err());
        assert!(validate_profile_arguments(&["--".into(), "C:\\Project".into()]).is_ok());
    }

    #[test]
    fn a_named_instance_cannot_use_the_default_instances_directory() {
        let root = tempfile::tempdir().unwrap();
        let child = root.path().join("child");
        fs::create_dir(&child).unwrap();
        let result = IsolatedDesktop::prepare(
            &root.path().join("Antigravity.exe"),
            "unused",
            &child,
            [root.path().to_path_buf()],
        );
        assert!(matches!(result, Err(error) if error.contains("不能与其他实例目录重叠")));
    }

    #[test]
    fn isolation_environment_is_scoped_to_the_child_process() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("profile");
        #[cfg(target_os = "macos")]
        let open_shim_dir = {
            fs::create_dir_all(&home).unwrap();
            ensure_macos_open_shim(&home).unwrap()
        };
        let isolated = IsolatedDesktop {
            home,
            #[cfg(target_os = "macos")]
            open_shim_dir,
        };
        let mut command = Command::new(root.path().join("Antigravity"));
        isolated.configure(&mut command);
        let env: std::collections::HashMap<_, _> = command.get_envs().collect();
        #[cfg(target_os = "windows")]
        assert_eq!(
            env[std::ffi::OsStr::new("USERPROFILE")],
            Some(isolated.home.as_os_str())
        );
        #[cfg(target_os = "macos")]
        {
            assert_eq!(
                env[std::ffi::OsStr::new("HOME")],
                Some(isolated.home.as_os_str())
            );
            let path_val = env[std::ffi::OsStr::new("PATH")].unwrap();
            let first = std::env::split_paths(path_val).next().unwrap();
            assert_eq!(first, isolated.home.join(".local").join("bin"));
        }
        assert_eq!(
            env[std::ffi::OsStr::new(FILE_STORAGE_ENV)],
            Some("1".as_ref())
        );
        assert_eq!(env[std::ffi::OsStr::new("JETSKI_OAUTH_TOKEN")], None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_external_clone_layout_reuses_profile_home_without_touching_real_home() {
        let root = tempfile::tempdir().unwrap();
        let clone_home = root.path().join("acc2");
        let profile = clone_home
            .join("Library")
            .join("Application Support")
            .join("Antigravity");
        fs::create_dir_all(&profile).unwrap();
        assert_eq!(external_macos_clone_home(&profile), Some(clone_home.clone()));
        assert_eq!(
            resolve_instance_home("00000000-0000-0000-0000-000000000001", Some(&profile)).unwrap(),
            clone_home
        );
        if let Some(real_home) = dirs::home_dir() {
            let main_profile = real_home
                .join("Library")
                .join("Application Support")
                .join("Antigravity");
            assert_eq!(external_macos_clone_home(&main_profile), None);
        }
    }
}
