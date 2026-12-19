import { useApp } from "../../state";
import { BodyScreen } from "../../ui/body/screen";
import { PageContext } from "../../ui/kit";
import { Train } from "../../ui/train/page";

export default function TrainPage() {
  const { session } = useApp();
  if (session === "local") return <PageContext value="train"><Train key="local" local /></PageContext>;
  return <BodyScreen page="train">{snapshot => <Train key="account" local={false} history={snapshot.workouts} olderThrough={snapshot.olderWorkoutsThrough} trends={snapshot.trends} dayStartHour={snapshot.dayStartHour} />}</BodyScreen>;
}
