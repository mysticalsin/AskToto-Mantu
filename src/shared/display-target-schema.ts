import { z } from 'zod'

/** `showOnDisplay` in settings: null is "where my pointer is"; otherwise the display the person picked. */
export const showOnDisplaySchema = z
  .object({
    id: z.number().int(),
    label: z.string().max(200),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive()
  })
  .nullable()
  .default(null)
