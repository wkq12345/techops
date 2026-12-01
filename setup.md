//local terminal access to ec2

aws ssm start-session --target i-0b3c6a62b2ce1fd3a --region ap-southeast-1 --document-name AWS-StartPortForwardingSessionToRemoteHost --parameters host=172.18.0.2,portNumber=5432,localPortNumber=15433