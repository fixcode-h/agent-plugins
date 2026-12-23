/**
 * 核对手写声明用的类型：生成的 .tmp/panel-modules/check.ts（scripts/lib/panel-modules.mjs）逐个导出调下面三个函数，
 * 对不上时 tsc 在那一行报错，报错里的中文就是原因
 */

type IsAny<T> = 0 extends 1 & T ? true : false

/** 对象里能写的字段（联合类型每一支的都算）；数组、函数、字符串这些不看 */
type Keys<T> = T extends object
  ? T extends readonly unknown[] | ((...a: never[]) => unknown)
    ? never
    : keyof T
  : never

/** 声明里写了、面板那边没有的字段；面板那边本来就不是普通对象的不看 */
type Extra<D, R> = [Keys<R>] extends [never] ? never : Exclude<Keys<D>, Keys<R>>

/** 每个参数里多出来的字段；面板连整个参数都去掉了的写第几个（JS 里多传的会被悄悄丢掉） */
type ExtraParams<A extends unknown[], B extends unknown[]> = {
  [I in keyof A]-?: I extends keyof B
    ? Extra<A[I], B[I]>
    : number extends B['length']
      ? never
      : `参数 ${string & I}（从 0 数）`
}[number]

/**
 * 声明里有、面板已经没有的：参数里的选项、整个参数、返回值里的字段。可选的那些被删掉或改名时两边照样可赋值，
 * 插件传了没用、读到的一直是空，只能单独查
 */
export type Gone<D, R> = D extends (...a: infer A) => infer DR
  ? R extends (...a: infer B) => infer RR
    ? ExtraParams<A, B> | Extra<Awaited<DR>, Awaited<RR>>
    : never
  : never

/** 面板那边取到的类型是 any 时怎么赋值都对，等于没核对 */
export declare function known<T>(ok: IsAny<T> extends true ? '面板那边取到的类型是 any，核对不了' : 'ok'): void

export declare function options<G>(ok: [G] extends [never] ? 'ok' : { 声明里有而面板没有: G }): void

/** 按文本认导出名时漏了的（声明换了写法）也要报，不能悄悄不核对 */
export declare function allNames<Declared, Checked>(
  ok: [Exclude<Declared, Checked>] extends [never] ? 'ok' : { 声明里的这些导出没核对到: Exclude<Declared, Checked> },
): void
