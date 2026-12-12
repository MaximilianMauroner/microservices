export const FEEDBACK_TEMPLATE = [
  { id: "comfort", kind: "choice", prompt: "How did you feel during our hangout?", options: ["Very comfortable", "Mostly comfortable", "Mixed", "Somewhat uncomfortable", "Very uncomfortable"] },
  { id: "disliked", kind: "long_text", prompt: "Was there anything I said or did that you did not like, or that made you uncomfortable?" },
  { id: "different", kind: "long_text", prompt: "Is there anything you would like me to do differently next time?" },
  { id: "enjoyed", kind: "long_text", prompt: "Was there anything you especially enjoyed or would like more of?" },
  { id: "follow_up", kind: "choice", prompt: "Do you want me to follow up with you?", options: ["No", "Yes", "Only if you think it would help"] },
  { id: "identity", kind: "short_text", prompt: "Your name or contact details" }
] as const;

export const DEFAULT_FEEDBACK_INTRODUCTION = "Thanks for hanging out with me. I care about how people feel around me, and I know some feedback can be awkward to say in the moment. Every question is optional, and you do not need to give your name.";
