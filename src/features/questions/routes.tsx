import { lazyPage } from '../../shared/shell/lazyPage'
import { dualRoutes, Gate } from '../../shared/shell/routing'

const QuestionsPage = lazyPage(() => import('./QuestionsPage'))

export const questionRoutes = [
  ...dualRoutes('sorular', 'questions', <Gate roles={['vet', 'expert']}><QuestionsPage /></Gate>),
]
