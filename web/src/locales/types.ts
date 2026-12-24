/** Shape a translation must match: exactly the keys of the zh-CN source namespace. */
export type Messages<T> = { readonly [K in keyof T]: string };
