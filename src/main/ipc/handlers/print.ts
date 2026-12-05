import type { printRequestSchemas } from '@shared/ipc/schemas/print'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const printHandlers: IpcHandlersFor<typeof printRequestSchemas> = {
  'print.export_pdf': async (payload, ctx) => {
    const { printService } = await import('@main/services/PrintService')
    return printService.exportToPdf(payload, ctx.senderId)
  },
  'print.print': async (payload) => {
    const { printService } = await import('@main/services/PrintService')
    return printService.print(payload)
  }
}
