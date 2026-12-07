import { lazyPage } from '../../shared/shell/lazyPage'
import { dualRoutes, Gate } from '../../shared/shell/routing'

const PatientsPage = lazyPage(() => import('./PatientsPage'))
const PatientDetailPage = lazyPage(() => import('./PatientDetailPage'))

// Patient records belong to a clinic: vets keep them, clinic owners and radiologists look things up.
const ROLES = ['vet', 'clinic_owner', 'expert'] as const

export const patientRoutes = [
  ...dualRoutes('hastalar', 'patients', <Gate roles={[...ROLES]}><PatientsPage /></Gate>),
  ...dualRoutes('hastalar/:id', 'patients/:id', <Gate roles={[...ROLES]}><PatientDetailPage /></Gate>),
]
