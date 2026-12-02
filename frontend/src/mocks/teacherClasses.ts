import type { TeacherClass } from '../types/teacher'

export type ClassOption = TeacherClass

export const teacherClasses: TeacherClass[] = [
  {
    id: '1',
    class_id: '1',
    subject: 'Interactiunea om-calculator',
    time: '08:00 - 10:00',
    group: '933',
    required_group: '933',
    building_name: 'Univ Dimitrie Cantemir, etaj 5',
  },
  {
    id: '2',
    class_id: '2',
    subject: 'Programare web',
    time: '10:00 - 12:00',
    group: '933/1',
    required_group: '933/1',
    building_name: 'Cladirea Centrala UBB',
  },
  {
    id: '3',
    class_id: '3',
    subject: 'Baze de date',
    time: '12:00 - 14:00',
    group: '933/2',
    required_group: '933/2',
    building_name: 'Cladirea FSEGA',
  },
  {
    id: '4',
    class_id: '4',
    subject: 'Inteligenta artificiala',
    time: '14:00 - 16:00',
    group: 'IE3',
    required_group: 'IE3',
    building_name: 'Cladirea FSEGA',
  },
]
