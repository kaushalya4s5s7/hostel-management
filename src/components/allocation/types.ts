/** What the allocation forms need to know about a vacant bed (see `listVacantBeds`). */
export interface VacantBed {
  id: string;
  roomNumber: string;
  bedCode: string;
  monthlyPaise: number | null;
  depositPaise: number | null;
}
