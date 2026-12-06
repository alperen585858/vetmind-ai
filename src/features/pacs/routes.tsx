import { lazyPage } from '../../shared/shell/lazyPage'
import { dualRoutes, Gate } from '../../shared/shell/routing'

const PacsInbox = lazyPage(() => import('./PacsInbox'))

export const pacsRoutes = [...dualRoutes('pacs', 'pacs', <Gate roles={['vet', 'clinic_owner']}><PacsInbox /></Gate>)]
