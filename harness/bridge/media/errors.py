"""Public error vocabulary. Never interpolate exception messages or request inputs."""
import json
from uuid import UUID

PROVIDERS = {
    401: ('PROVIDER_AUTH', '服务商拒绝认证（401），请核对模型密钥。'),
    403: ('PROVIDER_ACCESS', '服务商拒绝访问（403），请检查模型权限。'),
    402: ('PROVIDER_BALANCE', '服务商余额不足（402），请检查账户余额。'),
    429: ('PROVIDER_LIMIT', '服务商限流（429），请稍后检查任务记录。'),
}
REASONS = {
    'VERSION_CONFLICT': ('内容有新版本，请重新读取当前对话进度后再修改。', 'user_action'),
    'BRIEF_REQUIRED': ('保存口播前需要先整理并保存提纲；可由助手根据本次已知信息完成，不需用户填表。', 'user_action'),
    'SCRIPT_REQUIRED': ('先保存当前文稿，再编排引用其段落的分镜。', 'user_action'),
    'PROJECT_CHANGED_RESUME_REQUIRED': ('该稿件在别处已修改，请重新接续这个项目并核对最新内容。', 'user_action'),
    'LATER_USER_CONFIRMATION_REQUIRED': ('请先展示本次待确认内容，等用户在下一条消息明确确认后再继续。', 'user_action'),
    'NO_PENDING_CONFIRMATION': ('当前没有有效的待确认版本，请先准备并展示要确认的内容。', 'user_action'),
    'OUTSIDE_CONVERSATION': ('只能使用本次对话已选入的素材或任务。', 'user_action'),
    'INCOMPLETE_PACKAGE': ('完整内容包还需要提纲、文稿和拍摄分镜。', 'user_action'),
    'REVIEW_REQUIRED': ('当前版本尚未确认，可先导出草稿，或展示完整内容请用户确认。', 'user_action'),
    'STALE_REFERENCE': ('引用内容已更新，请按提纲、文稿、分镜顺序核对并更新引用。', 'user_action'),
    'CREDENTIAL_CHANGED': ('模型凭据已更换，请核对当前账户并重新授权新任务。', 'user_action'),
    'NOT_FOUND': ('记录不存在，请刷新后选择现有记录。', 'user_action'),
    'PROJECT_REQUIRED': ('请先选择或建立本次创作项目。', 'user_action'),
    'REFERENCE_MISMATCH': ('引用类型与当前步骤不匹配，请重新选择来源。', 'user_action'),
    'PROJECT_MISMATCH': ('引用属于其他项目，请重新选择当前项目的版本。', 'user_action'),
    'OUTPUT_REVISION_REQUIRED': ('请刷新现有输出并按最新版本保存。', 'user_action'),
    'STALE_CONFIRMATION': ('内容已更新，请重新展示并确认当前版本。', 'user_action'),
    'CONFIRMATION_TARGET_MISMATCH': ('确认对象与当前版本不符，请重新选择内容。', 'user_action'),
    'RESTORED_READ_ONLY': ('此恢复副本为只读，请切换到可写工作区。', 'user_action'),
    'MODEL_INPUT_TOO_LARGE': ('选中资料超过模型输入上限，请减少引用或分段处理。', 'user_action'),
    'NO_EVIDENCE': ('当前引用缺少原文依据，请补充可核对的来源。', 'user_action'),
    'UNVERIFIED_SOURCE': ('来源尚未核对，请先确认原文和版本。', 'user_action'),
    'SOURCE_URL_REQUIRED': ('该来源缺少原文链接，请先补全来源记录。', 'user_action'),
    'UNKNOWN_SOURCE_CONFIG': ('来源配置已变更，请刷新后重新选择。', 'user_action'),
    'INVALID_SCRIPT': ('文稿未通过校验，请核对段落引用和拍摄时长。', 'user_action'),
    'INVALID_SHOOTING_PLAN': ('拍摄方案未通过校验，请核对设备、镜头和文稿引用。', 'user_action'),
    'UNSELECTED_REFERENCE': ('生成内容引用了未选择的资料，请核对已选来源。', 'user_action'),
    'MEMORY_NOT_PUBLIC': ('所选素材尚未确认，请先核对并确认该版本。', 'user_action'),
    'MODEL_NOT_AUTHORIZED': ('请检查模型密钥和本次调用授权。', 'user_action'),
    'ACCESS_DENIED': ('当前账号没有访问权限。', 'none'),
    'STALE_INPUT': ('资料版本已更新，请重新选择输入。', 'user_action'),
    'STALE_OUTPUT': ('输出版本已更新，请刷新后查看。', 'user_action'),
    'IDEMPOTENCY_CONFLICT': ('请求编号已用于其他内容，请核对任务记录。', 'reconcile'),
    'INVALID_OUTPUT': ('模型输出格式无效，请核对任务记录。', 'user_action'),
    'OUTCOME_UNKNOWN': ('请求已经发送，结果尚未确认，请核对服务商记录后再操作。', 'reconcile'),
    'INVALID_REQUEST': ('请求内容无效，请核对输入。', 'user_action'),
    'OPERATION_FAILED': ('操作未完成，请查看任务记录并检查配置。', 'user_action'),
}


class KnownFailure(Exception):
    """Provider or output processing returned a definite result."""


def public_error(error, operation, correlation_id=None):
    reason = error.args[0] if isinstance(error, Exception) and len(error.args) == 1 else None
    reason = reason if type(reason) is str else None
    provider = next((n for n in PROVIDERS if reason == f'PROVIDER_HTTP_{n}'), None)
    if provider and isinstance(error, KnownFailure):
        code, message = PROVIDERS[provider]
        detail = dict(code=code, safe_message=message, retry_class='user_action', provider_code=str(provider))
    else:
        fallback = 'INVALID_REQUEST' if isinstance(error, (ValueError, KeyError, TypeError)) else 'OPERATION_FAILED'
        code = reason if reason in REASONS else fallback
        message, retry_class = REASONS[code]
        detail = dict(code=code, safe_message=message, retry_class=retry_class)
    if correlation_id:
        try:
            detail['correlation_id'] = str(UUID(correlation_id))
        except (ValueError, TypeError, AttributeError):
            pass
    return detail


def stored_error(raw, attempt_id):
    try:
        saved=json.loads(raw)
    except (ValueError, TypeError):
        saved=None
    if isinstance(saved, dict):
        code=saved.get('code')
        for status,(provider_code, _) in PROVIDERS.items():
            if code == provider_code and saved.get('provider_code') == str(status):
                return public_error(KnownFailure(f'PROVIDER_HTTP_{status}'), 'job', attempt_id)
        reason=code if isinstance(code,str) and code in REASONS else 'OPERATION_FAILED'
    else:
        reason=raw.removeprefix('KnownFailure: ') if isinstance(raw,str) else 'OPERATION_FAILED'
    return public_error(KnownFailure(reason), 'job', attempt_id)
