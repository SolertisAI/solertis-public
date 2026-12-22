export interface ContributionTask {
  id: string;
  title: string;
  description: string;
  questions: ContributionQuestion[];
}

export interface ContributionQuestion {
  id: string;
  text: string;
  placeholder: string;
}
