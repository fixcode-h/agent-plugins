import { z } from 'zod'

/**
 * 图片资源的本地处理（缩放、高清化、裁透明边）的接口契约：页面和服务端共用一份。
 * 处理结果存成这张图的新一版，旧的各版都还在，点一下就能换回去，所以这里不需要「撤销」接口
 */

/** 处理后的边长上限：和 DesignImage 的 width / height 上限一致，导出成贴图也不会超过引擎常用的上限 */
export const IMAGE_TOOL_MAX = 4096

const side = z.number().int().min(1).max(IMAGE_TOOL_MAX)

export const ImageProcessInput = z.object({
  /** 从哪一版处理：省略时用当前选中的那版 */
  variant: z.number().int().min(0).optional(),
  op: z.discriminatedUnion('kind', [
    /** 缩放到指定宽高（放大缩小都行）；比例由页面锁，服务端按给的宽高照做 */
    z.object({ kind: z.literal('resize'), width: side, height: side }),
    /** 高清化：按倍数放大再适度锐化；sharpen 省略时按倍数取一个合适的强度 */
    z.object({
      kind: z.literal('upscale'),
      scale: z.union([z.literal(2), z.literal(3), z.literal(4)]),
      sharpen: z.number().min(0).max(1).optional(),
    }),
    /** 裁掉四周多余的透明边：不透明度高于 threshold（0~254）的算内容，裁完四周再留 padding 像素 */
    z.object({
      kind: z.literal('trim'),
      threshold: z.number().int().min(0).max(254).default(8),
      padding: z.number().int().min(0).max(256).default(0),
    }),
  ]),
})
export type ImageProcessInput = z.infer<typeof ImageProcessInput>
export type ImageProcessOp = ImageProcessInput['op']
/** 请求体（带默认值的字段可以不写） */
export type ImageProcessBody = z.input<typeof ImageProcessInput>
