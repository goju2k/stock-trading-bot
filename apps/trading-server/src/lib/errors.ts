// 무엇이 던져졌든(문자열, undefined 포함) 알림에 쓸 문장으로 바꾼다 - 오류를 처리하다 또 오류가 나지 않게.
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error ?? '알 수 없는 오류');
}

// 하나씩 차례로 처리하되 중간에 실패해도 나머지를 끝까지 처리하고, 마지막에 첫 오류를 던진다.
export async function eachSafely<T>(items: Iterable<T>, run: (item: T) => Promise<unknown>) {
  const errors: unknown[] = [];
  // eslint-disable-next-line no-restricted-syntax
  for (const item of items) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await run(item);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw errors[0];
}