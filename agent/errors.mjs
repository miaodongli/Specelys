// Only errors explicitly written for the user cross the bridge.
export class PublicError extends Error {}

export function preparationError(error) {
  const detail =
    error instanceof PublicError
      ? error.message
      : error?.message === 'environment_root'
        ? '请选择项目文件夹，避开虚拟环境或依赖目录。'
        : '请检查项目路径、访问权限和可用空间。'
  return new PublicError('项目文件准备失败。' + detail)
}
